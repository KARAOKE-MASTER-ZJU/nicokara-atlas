import type { LibraryData, LibraryRow } from "@/modules/library/model.js";
import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import { validateLibrary } from "@/modules/library/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import type {
  JobFailure,
  ResourceJob,
} from "@/modules/resources/queue/model.js";
import type { ResourceCandidates } from "./attribution.js";
import { saveResourceReview } from "@/modules/resources/imports/reviews.js";
import { appendSearchResources } from "./attribution.js";
import { RESOURCE_SEARCH_MAX_ATTEMPTS } from "./lookup.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as searchRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 将搜索归属产生的待核对分 P 写入核对表，并把归属统计累加到任务记录
 * @param client 事务内的数据库连接
 * @param job 当前搜索任务
 * @param merged 本次搜索归属结果
 */
async function persistSearchAttribution(
  client: PoolClient,
  job: ResourceJob,
  merged: ReturnType<typeof appendSearchResources>,
) {
  if (!Object.values(merged.counts).some(Boolean)) return;
  let pending = 0;
  for (const { item, entry } of merged.reviews)
    pending += await saveResourceReview(client, job.id, item, entry);
  await searchRepository.writeAttribution(client, [
    job.id,
    pending,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(merged.counts).map(([key, value]) => [
          key,
          (Number(job.attribution_counts?.[key]) || 0) + value,
        ]),
      ),
    ),
  ]);
}

/**
 * 查询候选视频分 P 中已存在核对记录的 ID，并据此计算本首歌的归属结果
 * @param client 事务内的数据库连接
 * @param library 当前已加锁的曲库数据
 * @param trackId 目标歌曲 ID
 * @param items 搜索返回的候选视频列表
 * @returns 归属与入库计算结果
 */
async function prepareSearchAttribution(
  client: PoolClient,
  library: LibraryData,
  trackId: string,
  items: ResourceCandidates,
) {
  const identities = [
    ...new Set(
      items.flatMap((item) =>
        (item.parts || []).map(
          (part) => `${item.bvid}#${Number(part.page) || 1}`,
        ),
      ),
    ),
  ];
  const reviews = identities.length
    ? (await searchRepository.reviewedResourceIds(client, [identities])).rows
    : [];
  return appendSearchResources(library, trackId, items, {
    reviewedIds: new Set(reviews.map((r) => r.id)),
  });
}

// 自动暂停后的冷却时长（10 分钟）
export const SKIPPED_SONG_PAUSE_MS = 10 * 60 * 1000;

/**
 * 统计当前位置向前连续失败的歌曲数，每连续跳过 5 首触发一次冷却暂停
 * @param job 当前搜索任务
 * @param index 当前失败歌曲在任务列表中的下标
 * @param now 当前时间戳（毫秒）
 * @returns 触发冷却时返回恢复时间 ISO 字符串，否则返回 null
 */
export function skippedSongPauseUntil(
  job: ResourceJob,
  index: number,
  now = Date.now(),
) {
  const failed = new Set<string | undefined>(
    (job.failures || []).map((f) => f.trackId),
  );
  failed.add(job.track_ids[index]);
  let consecutive = 0;
  for (let i = index; i >= 0 && failed.has(job.track_ids[i]); i--)
    consecutive++;
  return consecutive > 0 && consecutive % 5 === 0
    ? new Date(now + SKIPPED_SONG_PAUSE_MS).toISOString()
    : null;
}

/**
 * 为指定歌曲添加或移除「待重新搜索」标签
 * @param data 待修改的曲库数据
 * @param trackId 目标歌曲 ID
 * @param pending 为 true 时打标，为 false 时清除
 * @returns 歌曲标签是否发生了实际变更
 */
export function setSearchRetryTag(
  data: LibraryData,
  trackId: string,
  pending: boolean,
) {
  const track = data.tracks.find((t) => t.id === trackId);
  if (!track) return false;
  const id = "pending-resource-search";
  if (pending) {
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name: "待重新搜索",
        scope: "track",
        category: "收录状态",
      });
    if ((track.tagIds || []).includes(id)) return false;
    track.tagIds = [...(track.tagIds || []), id];
  } else {
    if (!(track.tagIds || []).includes(id)) return false;
    track.tagIds = track.tagIds.filter((t) => t !== id);
  }
  return true;
}

// 搜索执行器当前处理的单步曲目信息
export interface SearchStep {
  trackId: string;
  index: number;
}

/**
 * 从已扫描曲目集合中筛出目前至少关联了一个资源的歌曲 ID
 * @param data 曲库数据
 * @param visited 已扫描过的歌曲 ID 集合
 * @returns 已有资源的歌曲 ID 数组
 */
function visitedTracksWithResources(data: LibraryData, visited: Set<string>) {
  const usedVersions = new Set(data.videos.map((video) => video.songVersionId));
  return [
    ...new Set(
      data.versions
        .filter(
          (version) =>
            visited.has(version.trackId) && usedVersions.has(version.id),
        )
        .map((version) => version.trackId),
    ),
  ];
}

/**
 * 持久化搜索带来的曲库变更，并在有实际资源写入时记录归属到该歌曲提交者的操作日志
 * @param client 事务内的数据库连接
 * @param row 已加锁的曲库原始行
 * @param data 更新后的曲库数据
 * @param job 当前搜索任务
 * @param trackId 当前歌曲 ID
 * @param added 新增资源条数
 * @param partial 是否属于失败时的部分结果写入
 */
async function saveSearchLibrary(
  client: PoolClient,
  row: LibraryRow,
  data: LibraryData,
  job: ResourceJob,
  trackId: string,
  added: number,
  partial: boolean,
) {
  const version = await libraryRepository.replaceLockedLibrary(
    client,
    row,
    data,
  );
  // 仅打了「待重新搜索」标签但未导入任何新资源时，不记导入活动日志
  if (partial && !added) return;
  const actor = Object.hasOwn(job.track_actors || {}, trackId)
    ? job.track_actors[trackId]
    : job.actor;
  await recordActivity(client, actor, "search.import", {
    jobId: job.id,
    trackId,
    version,
    added,
    ...(partial ? { partial: true } : {}),
  });
}

/**
 * 在短事务内提交单首歌曲的搜索结果并推进游标，若任务已暂停或取消则丢弃迟到结果
 * @param pool 数据库连接池
 * @param job 当前搜索任务
 * @param step 当前曲目与游标位置
 * @param items 搜索得到的候选视频列表
 * @param elapsed 计算本曲搜索耗时（秒）的回调
 */
export async function saveSearchSuccess(
  pool: Pool,
  job: ResourceJob,
  { trackId, index }: SearchStep,
  items: ResourceCandidates,
  elapsed: () => number,
) {
  await transaction(pool, async (client) => {
    // 严格遵守“先锁任务行、再锁曲库行”顺序：确认任务仍在 running，避免暂停/取消后迟到结果入库
    const state = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (state?.status !== "running") return;
    await searchRepository.addElapsed(client, [job.id, elapsed()]);
    const row = await libraryRepository.requireLockedLibrary(client);
    // 归属候选视频、写入待核对项并刷新已扫描曲目的资源覆盖列表
    const merged = await prepareSearchAttribution(
      client,
      row.data,
      trackId,
      items,
    );
    await persistSearchAttribution(client, job, merged);
    const visited = new Set(job.track_ids.slice(0, index + 1));
    await searchRepository.setResourceTrackIds(client, [
      job.id,
      JSON.stringify(visitedTracksWithResources(merged.data, visited)),
    ]);
    // 清除该曲目可能存在的「待重新搜索」标签，有改动时保存曲库并推进任务游标
    const cleared = setSearchRetryTag(merged.data, trackId, false);
    if (merged.added || cleared)
      await saveSearchLibrary(
        client,
        row,
        merged.data,
        job,
        trackId,
        merged.added,
        false,
      );
    await searchRepository.completeSearchStep(client, [
      job.id,
      index + 1,
      merged.added,
      trackId,
    ]);
  });
}

/**
 * 记录单曲搜索失败原因并更新游标与冷却策略
 * @param client 事务内的数据库连接
 * @param job 当前搜索任务
 * @param step 当前曲目与游标位置
 * @param error 失败错误对象
 * @param now 获取当前毫秒时间戳的函数
 */
async function recordFailure(
  client: PoolClient,
  job: ResourceJob,
  step: SearchStep,
  error: JobFailure,
  now: () => number,
) {
  // 耗尽重试次数时保留游标在当前曲目并强制冷却；不可重试错误则跳过当前曲目，连续跳过 5 首也触发冷却
  const retryCurrent = (error.attempts ?? 0) >= RESOURCE_SEARCH_MAX_ATTEMPTS;
  const pauseUntil = retryCurrent
    ? new Date(now() + SKIPPED_SONG_PAUSE_MS).toISOString()
    : skippedSongPauseUntil(job, step.index, now());
  await searchRepository.recordSearchFailure(client, [
    job.id,
    retryCurrent ? step.index : step.index + 1,
    step.trackId,
    JSON.stringify([
      {
        trackId: step.trackId,
        message: error.message,
        attempts: error.attempts || 1,
      },
    ]),
    pauseUntil,
  ]);
  if (pauseUntil)
    console.info(
      "Resource search auto-pause:",
      JSON.stringify({
        jobId: job.id,
        resumeAt: pauseUntil,
        reason: retryCurrent
          ? "current-song-retry-exhausted"
          : "five-consecutive-skipped-songs",
      }),
    );
}

/**
 * 在短事务内处理单曲搜索失败：保存可用的部分结果、标记待重新搜索并记录失败状态
 * @param pool 数据库连接池
 * @param job 当前搜索任务
 * @param step 当前曲目与游标位置
 * @param error 搜索抛出的失败错误
 * @param now 获取当前毫秒时间戳的函数
 */
export async function saveSearchFailure(
  pool: Pool,
  job: ResourceJob,
  step: SearchStep,
  error: JobFailure,
  now: () => number,
) {
  await transaction(pool, async (client) => {
    // 同样先锁任务行再锁曲库行，任务已非 running 时放弃本次迟到失败写回
    const state = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (state?.status !== "running") return;
    const row = await libraryRepository.requireLockedLibrary(client);
    // 若失败前已拉回部分有效视频结果，先将这部分归属入库并累加新增计数
    const partial = error.partialResult
      ? await prepareSearchAttribution(
          client,
          row.data,
          step.trackId,
          error.partialResult.items || [],
        )
      : null;
    const data = partial?.data ?? structuredClone(row.data);
    if (partial) {
      await persistSearchAttribution(client, job, partial);
      await searchRepository.addSearchResources(client, [
        job.id,
        partial.added,
      ]);
    }
    // 给失败歌曲打上「待重新搜索」标签，有变更时落库，最后更新失败记录与自动暂停时间
    const marked = setSearchRetryTag(data, step.trackId, true);
    if (partial?.added || marked) {
      validateLibrary(data);
      await saveSearchLibrary(
        client,
        row,
        data,
        job,
        step.trackId,
        partial?.added ?? 0,
        true,
      );
    }
    await recordFailure(client, job, step, error, now);
  });
}
