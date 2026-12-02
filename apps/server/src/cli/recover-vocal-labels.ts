import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import type {
  LibraryRow,
  LibraryData,
  LibraryVideo,
} from "../domains/library/model.js";
import type {
  LibraryChange,
  ChangedField,
} from "@atlas/shared/rules/library-changes";
import { createPool, transaction } from "../db/database.js";
import { validateLibrary } from "../domains/library/model.js";
import { saveHistorySnapshot } from "../domains/library/history.js";
import { recordActivity } from "../domains/accounts/repository.js";
import { resourceUnavailable } from "../domains/resources/resource-status.js";

type Evidence = Pick<
  LibraryVideo,
  | "id"
  | "title"
  | "url"
  | "sourceTitle"
  | "sourcePartTitle"
  | "resourceCheck"
  | "tagIds"
>;
interface Reference {
  videos: Evidence[];
  observedAt: string;
  sourceBackup: string;
}
type Timestamp = string | Date;
interface Activity {
  id?: string;
  created_at: Timestamp;
  action: string;
  details?: { videoId?: string; label?: string; changes?: LibraryChange[] };
}
interface RecoveryRow {
  id: string;
  url: string;
  cid: string | number | null;
  title: string;
  before: string[];
  after: string[];
  sourceTags: string[];
  sourceAt: Timestamp;
}
interface Decision {
  source: Evidence;
  tags: string[];
  at: Timestamp;
}
interface RecoveryOptions {
  reference: Reference;
  planFile: string;
  apply?: boolean;
  backupDirectory?: string;
}
const timestamp = (value: Timestamp) => Date.parse(String(value));
const vocalIds = ["on", "off", "vocal-unmarked", "vocal-pending-confirmation"];
const vocalNames: Record<string, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  "vocal-unmarked": "未标注Vocal",
  "vocal-pending-confirmation": "Vocal待确认",
};
const vocalTags = (tags: readonly string[] | undefined) =>
  [...new Set((tags || []).filter((id) => vocalIds.includes(id)))].sort();
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
function identity(value: string) {
  try {
    const url = new URL(value),
      key = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1];
    if (
      !["bilibili.com", "www.bilibili.com"].includes(url.hostname) ||
      !["https:", "http:"].includes(url.protocol) ||
      !key
    )
      return null;
    return { key, page: url.searchParams.get("p") || "1" };
  } catch {
    return null;
  }
}
function titles(video: Evidence) {
  const split = String(video.title || "").lastIndexOf(" / ");
  const title =
    video.sourceTitle ??
    (split < 0 ? video.title : video.title.slice(0, split));
  const composite =
    split >= 0 &&
    (!video.sourceTitle || video.title.startsWith(video.sourceTitle + " / "))
      ? video.title.slice(split + 3)
      : undefined;
  const part = video.sourcePartTitle?.trim()
    ? video.sourcePartTitle
    : composite?.trim()
      ? composite
      : undefined;
  return { title, part };
}

// A pre-incident snapshot supplies identities and labels. Later explicit user
// decisions take precedence, including intentional clearing of vocal tags.
export function planVocalLabelRecovery(
  library: LibraryData,
  reference: Reference,
  activities: Activity[] = [],
) {
  if (
    !Array.isArray(reference?.videos) ||
    !Number.isFinite(Date.parse(reference.observedAt))
  )
    throw Error("Invalid vocal recovery reference");
  const sources = new Map(
    reference.videos.map((v) => [v.id, structuredClone(v)]),
  );
  const decisions = new Map<string, Decision>(
    reference.videos.map((v) => [
      v.id,
      {
        source: structuredClone(v),
        tags: vocalTags(v.tagIds),
        at: reference.observedAt,
      },
    ]),
  );
  const later = activities
    .filter((a) => timestamp(a.created_at) > Date.parse(reference.observedAt))
    .sort(
      (a, b) =>
        timestamp(a.created_at) - timestamp(b.created_at) ||
        String(a.id || "").localeCompare(String(b.id || "")),
    );
  for (const activity of later) {
    const details = activity.details || {};
    if (activity.action === "vocal.label") {
      const source =
        details.videoId === undefined
          ? undefined
          : sources.get(details.videoId);
      if (
        source &&
        details.videoId !== undefined &&
        details.label !== undefined &&
        ["on", "off", "review"].includes(details.label)
      )
        decisions.set(details.videoId, {
          source: structuredClone(source),
          tags: [
            details.label === "review"
              ? "vocal-pending-confirmation"
              : details.label,
          ],
          at: activity.created_at,
        });
    }
    if (!["library.save", "library.edit"].includes(activity.action)) continue;
    for (const change of details.changes || []) {
      if (change.group !== "videos") continue;
      if (change.type === "remove") {
        sources.delete(change.id);
        decisions.delete(change.id);
        continue;
      }
      if (change.type === "add") {
        const source = structuredClone(change.after as Evidence);
        sources.set(change.id, source);
        decisions.set(change.id, {
          source: structuredClone(source),
          tags: vocalTags(source.tagIds),
          at: activity.created_at,
        });
        continue;
      }
      const source = sources.get(change.id);
      if (!source) continue;
      for (const field of change.fields || [])
        if (
          [
            "title",
            "sourceTitle",
            "sourcePartTitle",
            "url",
            "resourceCheck",
          ].includes(field.field)
        ) {
          if (Object.hasOwn(field.after, "value"))
            Reflect.set(
              source,
              field.field,
              structuredClone(field.after.value),
            );
          else Reflect.deleteProperty(source, field.field);
        }
      const field = change.fields?.find((f) => f.field === "tagIds") as
        | (ChangedField & {
            before: { value?: string[] };
            after: { value?: string[] };
          })
        | undefined;
      if (
        field &&
        !equal(vocalTags(field.before.value), vocalTags(field.after.value))
      )
        decisions.set(change.id, {
          source: structuredClone(source),
          tags: vocalTags(field.after.value),
          at: activity.created_at,
        });
    }
  }
  const videos = new Map(library.videos.map((v) => [v.id, v])),
    rows: RecoveryRow[] = [],
    skipped: { id: string; reason: string }[] = [];
  for (const [id, decision] of decisions) {
    if (
      !decision.tags.some((t) =>
        ["on", "off", "vocal-pending-confirmation"].includes(t),
      )
    )
      continue;
    const video = videos.get(id),
      source = decision.source;
    const skip = (reason: string) => skipped.push({ id, reason });
    if (!video) {
      skip("deleted");
      continue;
    }
    if (resourceUnavailable(video)) {
      skip("unavailable");
      continue;
    }
    if (equal(vocalTags(video.tagIds), decision.tags)) continue;
    const beforeIdentity = identity(source.url),
      afterIdentity = identity(video.url);
    if (
      !beforeIdentity ||
      !afterIdentity ||
      beforeIdentity.key !== afterIdentity.key
    ) {
      skip("url-changed");
      continue;
    }
    const oldCid = source.resourceCheck?.cid,
      newCid = video.resourceCheck?.cid;
    if (oldCid && newCid && String(oldCid) !== String(newCid)) {
      skip("cid-changed");
      continue;
    }
    if (
      beforeIdentity.page !== afterIdentity.page &&
      !(oldCid && newCid && String(oldCid) === String(newCid))
    ) {
      skip("page-changed");
      continue;
    }
    const oldTitles = titles(source),
      newTitles = titles(video);
    if (
      !oldTitles.title ||
      oldTitles.title !== newTitles.title ||
      (oldTitles.part !== undefined && oldTitles.part !== newTitles.part)
    ) {
      skip("title-changed");
      continue;
    }
    const after = [
      ...video.tagIds.filter((id) => !vocalIds.includes(id)),
      ...decision.tags,
    ];
    rows.push({
      id,
      url: video.url,
      cid: newCid ?? null,
      title: video.title,
      before: [...video.tagIds],
      after,
      sourceTags: decision.tags,
      sourceAt: decision.at,
    });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return {
    rows,
    skipped,
    counts: Object.fromEntries(
      ["on", "off", "vocal-pending-confirmation"].map((id) => [
        id,
        rows.filter((r) => r.sourceTags.includes(id)).length,
      ]),
    ),
  };
}
export const vocalRecoveryDigest = (rows: readonly RecoveryRow[]) =>
  createHash("sha256").update(JSON.stringify(rows)).digest("hex");
export function applyVocalLabelRecovery(
  library: LibraryData,
  rows: RecoveryRow[],
) {
  const data = structuredClone(library),
    videos = new Map(data.videos.map((v) => [v.id, v]));
  for (const row of rows) {
    const video = videos.get(row.id);
    if (
      !video ||
      resourceUnavailable(video) ||
      video.url !== row.url ||
      String(video.resourceCheck?.cid ?? "") !== String(row.cid ?? "") ||
      !equal(video.tagIds, row.before)
    )
      throw Error("Recovery target changed: " + row.id);
    video.tagIds = [...row.after];
  }
  for (const id of vocalIds)
    if (
      rows.some((r) => r.sourceTags.includes(id)) &&
      !data.tags.some((t) => t.id === id)
    )
      data.tags.push({
        id,
        name: vocalNames[id],
        scope: "video",
        category: "人声",
      });
  validateLibrary(data);
  return data;
}
export async function recoverVocalLabels(
  pool: Pool,
  { reference, planFile, apply = false, backupDirectory }: RecoveryOptions,
) {
  const expected = apply ? JSON.parse(await readFile(planFile, "utf8")) : null;
  return transaction(pool, async (client) => {
    const current = (
      await client.query<LibraryRow>(
        "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
      )
    ).rows[0];
    if (!current) throw Error("Missing library");
    const activities = (
      await client.query<Activity>(
        "SELECT id,created_at,action,details FROM account_activity WHERE created_at>$1 AND action IN ('library.save','library.edit','vocal.label') ORDER BY created_at,id",
        [reference.observedAt],
      )
    ).rows;
    const plan = planVocalLabelRecovery(current.data, reference, activities),
      digest = vocalRecoveryDigest(plan.rows);
    const summary = {
      applied: apply,
      referenceBackup: reference.sourceBackup,
      referenceAt: reference.observedAt,
      version: current.version,
      changed: plan.rows.length,
      counts: plan.counts,
      skipped: plan.skipped.reduce<Record<string, number>>(
        (out, row) => ((out[row.reason] = (out[row.reason] || 0) + 1), out),
        {},
      ),
      digest,
    };
    if (!apply) {
      await writeFile(
        planFile,
        JSON.stringify({ ...summary, ...plan }, null, 2),
        { flag: "wx", mode: 0o600 },
      );
      return summary;
    }
    if (
      expected.digest !== digest ||
      expected.referenceBackup !== reference.sourceBackup ||
      expected.referenceAt !== reference.observedAt
    )
      throw Error("Recovery plan changed; generate and review a new plan");
    if (!plan.rows.length) return summary;
    const data = applyVocalLabelRecovery(current.data, plan.rows),
      version = randomUUID();
    await mkdir(backupDirectory!, { recursive: true, mode: 0o700 });
    const backup = path.join(backupDirectory!, "before-" + version + ".json");
    await writeFile(
      backup,
      JSON.stringify({
        capturedAt: new Date().toISOString(),
        ...current,
        plan,
      }),
      {
        flag: "wx",
        mode: 0o600,
      },
    );
    await saveHistorySnapshot(client, current.version, current.data);
    const saved = await client.query(
      "UPDATE library_state SET data=$1,version=$2 WHERE id='main' AND version=$3 RETURNING version",
      [data, version, current.version],
    );
    if (saved.rowCount !== 1) throw Error("Recovery version conflict");
    await recordActivity(
      client,
      {
        id: "maintenance:vocal-recovery",
        username: "Vocal label recovery",
        kind: "system",
      },
      "library.vocal-recovery",
      {
        version,
        previousVersion: current.version,
        referenceBackup: reference.sourceBackup,
        backup,
        digest,
        count: plan.rows.length,
        counts: plan.counts,
        changes: plan.rows.map((r) => ({
          id: r.id,
          before: vocalTags(r.before),
          after: r.sourceTags,
        })),
      },
    );
    return { ...summary, version, backup };
  });
}
export async function main(args: readonly string[]) {
  const option = (name: string) => args[args.indexOf(name) + 1];
  if (
    !args.includes("--reference") ||
    !args.includes("--plan") ||
    (args.includes("--apply") && !args.includes("--backup-directory"))
  )
    throw Error(
      "Use --reference FILE --plan NEW_FILE [--apply --backup-directory DIR]",
    );
  const reference: Reference = JSON.parse(
      await readFile(option("--reference"), "utf8"),
    ),
    pool = createPool();
  try {
    console.log(
      JSON.stringify(
        await recoverVocalLabels(pool, {
          reference,
          planFile: option("--plan"),
          apply: args.includes("--apply"),
          backupDirectory: option("--backup-directory"),
        }),
      ),
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
