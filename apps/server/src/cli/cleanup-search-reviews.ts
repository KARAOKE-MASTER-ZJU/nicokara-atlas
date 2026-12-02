import type { ReviewRow } from "./review-row.js";
import type { LibraryData, LibraryRow } from "../domains/library/model.js";
import type { Pool } from "pg";
import { saveHistorySnapshot } from "../domains/library/history.js";
import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";

import { createPool, transaction } from "../db/database.js";
import { appendSearchResources } from "../domains/resources/search-service.js";
import { prepareNewResourceParts } from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { recordActivity } from "../domains/accounts/repository.js";
export function reconcileSearchReviews(
  library: LibraryData,
  reviews: ReviewRow[],
) {
  let data = library,
    added = 0,
    merged = 0,
    discarded = 0;
  for (const row of reviews) {
    const { item, part } = row.payload;
    let accepted = false;
    for (const trackId of row.track_ids || []) {
      const track = data.tracks.find((t) => t.id === trackId),
        version = data.versions.find((v) => v.trackId === trackId);
      if (!track || !version) continue;
      const parts = [track.title, ...(track.aliases || [])].flatMap((title) =>
        prepareNewResourceParts(title, { ...item, parts: [part] }, null, [
          version.displayName,
        ]),
      );
      if (!parts.some((p) => resourceIdentity(p.url) === row.id)) continue;
      const result = appendSearchResources(data, trackId, [
        { ...item, parts: [part] },
      ]);
      const ids = new Set(
        result.data.versions
          .filter((v) => v.trackId === trackId)
          .map((v) => v.id),
      );
      if (
        !result.data.videos.some(
          (v) => ids.has(v.songVersionId) && resourceIdentity(v.url) === row.id,
        )
      )
        continue;
      data = result.data;
      added += result.added;
      accepted = true;
    }
    if (accepted) merged++;
    else discarded++;
  }
  return { data, added, merged, discarded };
}
export async function cleanupSearchReviews(
  pool: Pool,
  { apply = false, backupDirectory = "/var/lib/nicokara-atlas/backups" } = {},
) {
  return transaction(pool, async (client) => {
    const reviews = (
      await client.query<ReviewRow>(
        "SELECT r.*,j.track_ids FROM resource_import_reviews r JOIN resource_search_jobs j ON j.id=r.job_id WHERE r.status='pending' AND r.payload->>'reason'='search-title-mismatch' AND j.job_type='search' ORDER BY r.id FOR UPDATE OF r",
      )
    ).rows;
    const row = (
      await client.query<LibraryRow>(
        "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
      )
    ).rows[0];
    const result = reconcileSearchReviews(row.data, reviews),
      summary = {
        apply,
        count: reviews.length,
        merged: result.merged,
        discarded: result.discarded,
        added: result.added,
      };
    if (!apply || !reviews.length) return summary;
    await mkdir(backupDirectory, { recursive: true });
    const backup =
      backupDirectory + "/search-review-cleanup-" + Date.now() + ".json";
    await writeFile(backup, JSON.stringify({ version: row.version, reviews }), {
      mode: 0o600,
      flag: "wx",
    });
    if (result.added) {
      await saveHistorySnapshot(client, row.version, row.data, {
        background: true,
      });
      await client.query(
        "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
        [result.data, randomUUID()],
      );
    }
    await client.query(
      "DELETE FROM resource_import_reviews WHERE id=ANY($1::text[]) AND status='pending' AND payload->>'reason'='search-title-mismatch'",
      [reviews.map((r) => r.id)],
    );
    await recordActivity(
      client,
      {
        id: "system:search-review-cleanup",
        username: "歌曲查找误生成核对记录修复",
        kind: "system",
      },
      "review.search-cleanup",
      summary,
    );
    return { ...summary, backup };
  });
}

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    console.log(
      JSON.stringify(
        await cleanupSearchReviews(pool, { apply: args.includes("--apply") }),
      ),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
