import type { ReviewRow } from "./review-row.js";
import type { DetailedVideo, BilibiliPart } from "@atlas/bilibili";
import type { LibraryData, LibraryRow } from "../modules/library/model.js";
import type { Pool } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { createPool, transaction } from "../infra/db/database.js";
import {
  appendImportPart,
  unclassifiedTrack,
} from "../modules/resources/imports/parts.js";
import { saveImportedLibrary } from "../modules/resources/imports/library-write.js";
import { recordActivity } from "../domains/accounts/repository.js";
import {
  planSourceImport,
  sourceImportCandidates,
  sourceCandidateQuery,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";

const ruleVersion = "song-title-20261020";
const pageNumber = (part: { page?: number }) => Number(part?.page) || 1;
const caption = (value: unknown) =>
  String(value || "")
    .normalize("NFKC")
    .trim();
const completeParts = (
  parts: BilibiliPart[] | undefined,
): parts is BilibiliPart[] =>
  Array.isArray(parts) &&
  parts.length > 0 &&
  parts.every((part, index) => Number(part.page) === index + 1);
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Old reviews save only the selected page. Never treat that as a full directory.
export function planImportReviewReprocessing(
  data: LibraryData,
  reviews: ReviewRow[],
  directories: DetailedVideo[] = [],
) {
  const byBvid = new Map(directories.map((item) => [item.bvid, item]));
  const versionTracks = new Map(data.versions.map((v) => [v.id, v.trackId]));
  return reviews.map((review) => {
    const { item, part, partCount } = review.payload;
    const keep = (reason: string) => ({
      id: review.id,
      action: "pending" as const,
      reason,
      refresh: false as const,
    });
    const supplied = byBvid.get(item.bvid);
    const source =
      supplied || (Number(partCount) === item.parts?.length ? item : null);
    if (
      !source ||
      source.metadataComplete === false ||
      !completeParts(source.parts)
    )
      return keep("incomplete-directory");
    const freshPart = source.parts.find(
      (p) => pageNumber(p) === pageNumber(part),
    );
    if (!freshPart || caption(freshPart.part) !== caption(part.part))
      return keep("changed-part");
    const fullItem = {
      ...item,
      description: item.description || source.description,
      parts: source.parts,
      metadataComplete: true,
    };
    const entry = planSourceImport(data.tracks, fullItem, data.versions).find(
      (p) => pageNumber(p.part) === pageNumber(part),
    );
    if (!entry) return keep("filtered");
    const identity = resourceIdentity(
      `https://www.bilibili.com/video/${item.bvid}/?p=${pageNumber(part)}`,
    );
    if (identity !== review.id) return keep("identity-mismatch");
    const assigned = data.videos
      .filter((v) => resourceIdentity(v.url) === identity)
      .map((v) => versionTracks.get(v.songVersionId));
    const candidates = [
      ...new Set([
        ...(entry.candidateIds || []),
        ...sourceImportCandidates(
          data.tracks,
          sourceCandidateQuery(fullItem, freshPart),
          {
            automatic: true,
            versions: data.versions,
          },
        ).map((c) => c.track.id),
      ]),
    ];
    const common = {
      id: review.id,
      reason: entry.reason,
      candidateIds: candidates,
      refresh: true as const,
    };
    if (entry.trackId) {
      if (assigned.some((id) => id !== entry.trackId))
        return keep("existing-association");
      return {
        ...common,
        action: "match" as const,
        trackId: entry.trackId,
        versionId: entry.versionId,
        title: data.tracks.find((t) => t.id === entry.trackId)!.title,
      };
    }
    if (
      entry.status === "review" ||
      candidates.length ||
      /(?:分词版|mv\s*&\s*live|live现场|cp联动)/iu.test(item.title)
    )
      return {
        ...common,
        action: "pending" as const,
        reason: entry.status === "review" ? entry.reason : "fuzzy",
      };
    const unclassified = data.tracks.find(
      (t) => t.id === "unclassified-resources" || t.title === "未归类",
    );
    if (assigned.some((id) => id !== unclassified?.id))
      return keep("existing-association");
    return { ...common, action: "unclassified" as const };
  });
}

export async function reprocessImportReviews(
  pool: Pool,
  {
    apply = false,
    expectedToken,
    directories = [],
    backupDirectory = "/var/lib/nicokara-atlas/backups",
  }: {
    apply?: boolean;
    expectedToken?: string;
    directories?: DetailedVideo[];
    backupDirectory?: string;
  } = {},
) {
  if (apply && !expectedToken)
    throw Error("Apply requires the token from a reviewed dry run");
  return transaction(pool, async (client) => {
    if (!apply)
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
    await client.query("SET LOCAL lock_timeout='5s'");
    const reviews = (
      await client.query<ReviewRow>(
        "SELECT r.* FROM resource_import_reviews r JOIN resource_search_jobs j ON j.id=r.job_id WHERE r.status='pending' AND j.job_type='import' ORDER BY r.id" +
          (apply ? " FOR UPDATE OF r" : ""),
      )
    ).rows;
    const row = (
      await client.query<LibraryRow>(
        "SELECT data,version FROM library_state WHERE id='main'" +
          (apply ? " FOR UPDATE" : ""),
      )
    ).rows[0];
    if (!row) throw Error("Main library is missing");
    const decisions = planImportReviewReprocessing(
      row.data,
      reviews,
      directories,
    );
    const token = digest({
      ruleVersion,
      version: row.version,
      reviews,
      decisions,
    });
    if (apply && token !== expectedToken)
      throw Error(
        "Review plan changed; run and inspect a fresh dry run before applying",
      );
    const matched = decisions.filter((d) => d.action === "match").length,
      unclassified = decisions.filter(
        (d) => d.action === "unclassified",
      ).length;
    const summary = {
      apply,
      ruleVersion,
      token,
      pendingBefore: reviews.length,
      matched,
      unclassified,
      remaining: reviews.length - matched - unclassified,
      decisions,
    };
    if (!apply || !reviews.length) return summary;
    const byId = new Map(reviews.map((r) => [r.id, r]));
    const changes = decisions
      .filter((d) => d.refresh)
      .map((d) => {
        const review = byId.get(d.id)!,
          payload = {
            ...review.payload,
            candidateIds: d.candidateIds,
            reason: d.reason,
            reprocessing: { ruleVersion, action: d.action },
          };
        return {
          decision: d,
          review,
          payload,
          trackId: undefined as string | undefined,
        };
      })
      .filter(
        (c) =>
          c.decision.action !== "pending" ||
          JSON.stringify(c.payload) !== JSON.stringify(c.review.payload),
      );
    if (!changes.length) return { ...summary, added: 0, updated: 0 };
    await mkdir(backupDirectory, { recursive: true });
    const backup =
      backupDirectory +
      "/import-review-reprocess-" +
      Date.now() +
      "-" +
      randomUUID() +
      ".json";
    await writeFile(
      backup,
      JSON.stringify({ ruleVersion, token, library: row, reviews }),
      { mode: 0o600, flag: "wx" },
    );
    const actor = {
      id: "system:import-review-reprocess",
      username: "歌名提取规则重跑",
      kind: "system" as const,
    };
    const data = structuredClone(row.data);
    let added = 0;
    for (const change of changes) {
      const { decision, review } = change;
      if (decision.action === "pending") continue;
      change.trackId =
        decision.action === "unclassified"
          ? unclassifiedTrack(data).id
          : decision.trackId;
      added += appendImportPart(
        data,
        review.payload.item,
        review.payload.part,
        change.trackId,
        decision.action === "match" ? decision.versionId : undefined,
      );
    }
    if (added)
      await saveImportedLibrary(
        client,
        row,
        data,
        actor,
        "review-reprocess:" + token,
        { background: false },
      );
    for (const { decision, review, payload, trackId } of changes) {
      const result = await client.query(
        "UPDATE resource_import_reviews SET status=$2,track_id=$3,payload=$4,updated_at=now() WHERE id=$1 AND status=$5 RETURNING id",
        [
          review.id,
          decision.action === "pending" ? "pending" : "resolved",
          trackId || review.track_id || null,
          JSON.stringify(payload),
          "pending",
        ],
      );
      if (result.rows.length !== 1)
        throw Error("Review changed during reprocessing: " + review.id);
    }
    const result = { ...summary, added, updated: changes.length, backup };
    await recordActivity(client, actor, "import.review-reprocess", result);
    return result;
  });
}

export async function main(args: readonly string[]) {
  const option = (name: string) =>
    args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
  for (const arg of args)
    if (
      arg !== "--apply" &&
      !/^--(?:directories|expect|backup-directory)=.+/u.test(arg)
    )
      throw Error("Unknown argument: " + arg);
  const directories = option("--directories")
    ? JSON.parse(await readFile(option("--directories")!, "utf8"))
    : [];
  const pool = createPool();
  try {
    console.log(
      JSON.stringify(
        await reprocessImportReviews(pool, {
          apply: args.includes("--apply"),
          expectedToken: option("--expect"),
          directories,
          backupDirectory: option("--backup-directory"),
        }),
      ),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
