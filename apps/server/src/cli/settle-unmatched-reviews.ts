import { requireLockedLibrary } from "../modules/library/repository.js";
import type { ReviewRow } from "./review-row.js";
import type { Pool } from "pg";
import { writeFile, mkdir } from "node:fs/promises";
import { createPool, transaction } from "../infra/db/database.js";
import {
  sourceImportCandidates,
  sourceCandidateAllowed,
  sourceCandidateQuery,
} from "@atlas/shared/rules/new-resource-rules";
import {
  unclassifiedTrack,
  appendImportPart,
} from "../modules/resources/imports/parts.js";
import { saveImportedLibrary } from "../modules/resources/imports/library-write.js";
import { recordActivity } from "../modules/accounts/repository.js";
export async function settleUnmatchedReviews(
  pool: Pool,
  { apply = false } = {},
) {
  return transaction(pool, async (client) => {
    const reviews = (
      await client.query<ReviewRow>(
        "SELECT r.* FROM resource_import_reviews r JOIN resource_search_jobs j ON j.id=r.job_id WHERE r.status='pending' AND j.job_type='import' ORDER BY r.id FOR UPDATE OF r",
      )
    ).rows;
    const row = await requireLockedLibrary(client);
    const data = structuredClone(row.data);
    const settled: { id: string; trackId: string }[] = [];
    let added = 0;
    for (const review of reviews) {
      const { item, part, candidateIds = [] } = review.payload;
      const query = sourceCandidateQuery(item, part);
      const suggested = candidateIds.filter((id) =>
        data.tracks.some(
          (t) =>
            t.id === id &&
            t.title !== "未归类" &&
            sourceCandidateAllowed(query, t),
        ),
      );
      if (suggested.length || sourceImportCandidates(data.tracks, query).length)
        continue;
      const trackId = unclassifiedTrack(data).id;
      added += appendImportPart(data, item, part, trackId);
      settled.push({ id: review.id, trackId });
    }
    const summary = {
      apply,
      pending: reviews.length,
      unclassified: settled.length,
      added,
      remaining: reviews.length - settled.length,
    };
    if (!apply || !settled.length) return summary;
    const directory = "/var/lib/nicokara-atlas/backups";
    await mkdir(directory, { recursive: true });
    const backup = directory + "/unmatched-reviews-" + Date.now() + ".json";
    await writeFile(
      backup,
      JSON.stringify({
        version: row.version,
        reviews: reviews.filter((r) => settled.some((s) => s.id === r.id)),
      }),
      { mode: 0o600, flag: "wx" },
    );
    const actor = {
      id: "system:unmatched-review-settlement",
      username: "无模糊候选资源自动未归类",
      kind: "system" as const,
    };
    if (added)
      await saveImportedLibrary(
        client,
        row,
        data,
        actor,
        "existing-review-settlement",
      );
    for (const entry of settled)
      await client.query(
        "UPDATE resource_import_reviews SET status='resolved',track_id=$2,updated_at=now() WHERE id=$1 AND status='pending'",
        [entry.id, entry.trackId],
      );
    await recordActivity(client, actor, "import.review-auto", summary);
    return { ...summary, backup };
  });
}

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    console.log(
      JSON.stringify(
        await settleUnmatchedReviews(pool, { apply: args.includes("--apply") }),
      ),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
