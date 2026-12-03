import type { LibraryData } from "@/modules/library/model.js";
import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { transaction } from "@/infra/db/database.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { DetailedVideo } from "@atlas/bilibili";
import { importPartId, type ReviewPart } from "./attribution.js";
import type { ImportReview } from "./repository.js";
import { appendImportPart, unclassifiedTrack } from "./parts.js";
import { saveImportedLibrary } from "./library-write.js";
import * as importRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

export async function saveResourceReview(
  client: PoolClient,
  jobId: string,
  item: DetailedVideo,
  entry: ReviewPart,
  { reopenResolved = false } = {},
) {
  const id = importPartId(item, entry.part);
  const payload = {
    item: { ...item, parts: [entry.part] },
    partCount: item.parts.length,
    part: entry.part,
    candidateIds: entry.candidateIds || [],
    reason: entry.reason,
  };
  const saved = await importRepository.upsertReview(client, [
    id,
    jobId,
    JSON.stringify(payload),
    reopenResolved,
  ]);
  return saved.rows.length;
}

export async function listImportReviews(
  pool: DatabaseQuery,
  page: number | string = 1,
) {
  const index = Number(page);
  if (!Number.isInteger(index) || index < 1 || index > 100000)
    throw Object.assign(Error("页码无效"), { status: 400 });
  const total = Number(
    (await importRepository.countPendingReviews(pool)).rows[0].count,
  );
  const items = (
    await importRepository.listPendingReviews(pool, [(index - 1) * 30])
  ).rows;
  return { items, total, page: index };
}

/** 执行一次人工核对，可关联到指定歌曲、放入未分类或忽略。已处理的记录直接返回原状态，避免重复入库。 */
export async function resolveImportReview(
  pool: Pool,
  value: unknown,
  actor: Actor | null,
) {
  const input = value as ReviewCommand;
  if (
    !input ||
    typeof input.id !== "string" ||
    !["match", "unclassified", "ignore"].includes(input.action)
  )
    throw Object.assign(Error("核对操作无效"), { status: 400 });
  return transaction(pool, async (client) => {
    const review = (await importRepository.lockReview(client, [input.id]))
      .rows[0];
    if (!review)
      throw Object.assign(Error("待核对资源不存在"), { status: 404 });
    if (review.status !== "pending") return { status: review.status, added: 0 };
    const status = input.action === "ignore" ? "ignored" : "resolved";
    const { trackId, added } =
      input.action === "ignore"
        ? { trackId: input.trackId, added: 0 }
        : await applyReview(client, input, review, actor);
    await importRepository.resolveReview(client, [
      input.id,
      status,
      trackId || null,
    ]);
    await recordActivity(client, actor, "import.review", {
      reviewId: input.id,
      action: input.action,
      status,
      trackId,
      targets: input.targets,
      added,
    });
    return { status, added, trackId };
  });
}

interface ReviewCommand {
  id: string;
  action: "ignore" | "match" | "unclassified";
  trackId?: string;
  versionId?: string | null;
  targets?: { trackId: string; versionId?: string | null }[];
}

function reviewTargets(input: ReviewCommand, data: LibraryData) {
  if (input.action === "unclassified")
    return [{ trackId: unclassifiedTrack(data).id, versionId: null }];
  const selections = input.targets || [
    { trackId: input.trackId, versionId: input.versionId },
  ];
  const invalidSelection = () =>
    Object.assign(Error("请选择有效的歌曲和原唱"), { status: 400 });
  if (
    !Array.isArray(selections) ||
    !selections.length ||
    selections.length > 100
  )
    throw invalidSelection();
  const targets = new Map<
    string,
    { trackId: string; versionId?: string | null }
  >();
  for (const selection of selections) {
    if (
      !selection ||
      typeof selection.trackId !== "string" ||
      (selection.versionId != null && typeof selection.versionId !== "string")
    )
      throw invalidSelection();
    if (!targets.has(selection.trackId))
      targets.set(selection.trackId, {
        trackId: selection.trackId,
        versionId: selection.versionId,
      });
  }
  return [...targets.values()];
}

async function applyReview(
  client: PoolClient,
  input: ReviewCommand,
  review: ImportReview,
  actor: Actor | null,
) {
  const row = await libraryRepository.requireLockedLibrary(client);
  const data = structuredClone(row.data);
  const targets = reviewTargets(input, data);
  let added = 0;
  for (const { trackId, versionId } of targets)
    added += appendImportPart(
      data,
      review.payload.item,
      review.payload.part,
      trackId,
      versionId,
    );
  if (added || input.action === "match")
    await saveImportedLibrary(client, row, data, actor, review.job_id, {
      background: false,
    });
  return { added, trackId: targets[0].trackId };
}
