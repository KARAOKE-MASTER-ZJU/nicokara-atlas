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

/**
 * 将单个待人工核对的视频分 P 写入核对表，必要时重开此前已解决但资源被删的记录
 * @param client 事务内的数据库连接
 * @param jobId 产生该待核对项的任务 ID
 * @param item 完整 B 站视频元数据
 * @param entry 分 P 信息及候选歌曲列表
 * @param options 可选配置，`reopenResolved` 为 true 时允许重开已解决记录
 * @returns 实际新增或重开的待核对条数（0 或 1）
 */
export async function saveResourceReview(
  client: PoolClient,
  jobId: string,
  item: DetailedVideo,
  entry: ReviewPart,
  { reopenResolved = false } = {},
) {
  const id = importPartId(item, entry.part);
  // 载荷中仅保留当前分 P 信息，避免把多 P 投稿的全部目录重复存入每条核对记录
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

/**
 * 分页查询当前待人工核对的资源列表与总数
 * @param pool 数据库查询对象
 * @param page 页码（从 1 开始）
 * @returns 当前页条目列表、总条数与页码
 */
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

/**
 * 处理单条人工核对操作，支持关联到一或多首歌曲、归入未分类或忽略
 * @param pool 数据库连接池
 * @param value 核对请求参数（id、action、目标歌曲/版本等）
 * @param actor 执行核对的操作者身份
 * @returns 核对结果状态、新增资源数及主目标歌曲 ID
 */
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
    // 先锁核对记录行，再按需锁曲库行；若已被其他操作处理则幂等返回原状态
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

// 人工核对接口的输入命令结构
interface ReviewCommand {
  id: string;
  action: "ignore" | "match" | "unclassified";
  trackId?: string;
  versionId?: string | null;
  targets?: { trackId: string; versionId?: string | null }[];
}

/**
 * 解析并校验人工核对的目标歌曲列表（支持多曲目联动归属与按曲目去重）
 * @param input 核对命令参数
 * @param data 当前曲库数据
 * @returns 去重后的目标歌曲与演唱版本列表
 */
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

/**
 * 在核对事务中锁住曲库并把分 P 写入所有目标歌曲，再以人工写入方式落库
 * @param client 事务内的数据库连接
 * @param input 核对命令参数
 * @param review 已加锁的核对记录行
 * @param actor 执行核对的操作者身份
 * @returns 实际新增资源数及首个目标歌曲 ID
 */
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
  // 人工核对归属以非后台写入（background: false）落库，保留正常人工修订语义
  if (added || input.action === "match")
    await saveImportedLibrary(client, row, data, actor, review.job_id, {
      background: false,
    });
  return { added, trackId: targets[0].trackId };
}
