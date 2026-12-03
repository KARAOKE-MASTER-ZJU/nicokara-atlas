import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { acceptTaskSubmission } from "@/infra/jobs/submission.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { ResourceJob } from "@/modules/resources/queue/model.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as searchRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 校验请求的歌曲 ID 列表并幂等提交资源搜索任务
 * @param pool 数据库连接池
 * @param trackIds 待搜索的歌曲 ID 列表
 * @param actor 提交操作的用户或系统身份
 * @param requestId 可选的幂等请求标识
 * @returns 创建或合并后的搜索任务记录
 */
export async function createResourceJob(
  pool: Pool,
  trackIds: unknown,
  actor?: Actor | null,
  requestId?: unknown,
) {
  if (
    !Array.isArray(trackIds) ||
    !trackIds.length ||
    trackIds.length > 10000 ||
    trackIds.some((id) => typeof id !== "string")
  )
    throw Object.assign(Error("请选择已保存的歌曲"), { status: 400 });
  const ids = [...new Set<string>(trackIds)];
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "search", intent: ids },
    (client) => submitSearch(client, ids, actor),
    async (client, id) => (await queueRepository.readJob(client, [id])).rows[0],
  );
}

/**
 * 规划本次搜索应合并到哪些活跃任务、去重后的歌曲列表及每首歌的提交者映射
 * @param active 当前所有活跃的资源任务（按执行顺序排列）
 * @param ids 本次提交的歌曲 ID 列表
 * @param actor 本次提交者
 * @returns 可合并的目标任务列表、去重后的歌曲列表及逐曲提交者映射
 */
function planSearchSubmission(
  active: ResourceJob[],
  ids: string[],
  actor?: Actor | null,
) {
  // 以队列中最后一个导入任务作为屏障：只合并屏障之后的普通搜索任务，防止新搜索越过导入任务插队
  const barrier = active.findLastIndex(
    (job) => job.job_type && job.job_type !== "search",
  );
  const waiting = active.filter(
    (job, index) =>
      index > barrier &&
      ["queued", "running", "paused"].includes(job.status) &&
      !job.retry_completed &&
      !job.retry_track_ids?.length &&
      (!job.job_type || job.job_type === "search"),
  );
  // 已在不可合并任务（如屏障前或含重试队列的任务）中排队的歌曲不再重复加入
  const occupied = new Set(
    active
      .filter((job) => !waiting.includes(job))
      .flatMap((job) => job.track_ids),
  );
  const tracks = [
    ...new Set([...waiting.flatMap((job) => job.track_ids), ...ids]),
  ].filter((id) => !occupied.has(id));
  // 合并各任务的逐曲提交者信息，保留先提交者的归属记录
  const actors: Record<string, Actor | null> = Object.assign(
    Object.create(null),
    ...waiting.map((job) => job.track_actors || {}),
  );
  for (const job of waiting) {
    for (const id of job.track_ids)
      if (!Object.hasOwn(actors, id)) actors[id] = job.actor || null;
  }
  if (actor)
    for (const id of ids) if (!Object.hasOwn(actors, id)) actors[id] = actor;
  return { waiting, tracks, actors };
}

/**
 * 在提交事务锁保护下校验歌曲存在性，并将新搜索合并到已有任务或创建新任务
 * @param client 事务内的数据库连接
 * @param ids 去重后的歌曲 ID 列表
 * @param actor 提交者身份
 * @returns 最终生效的搜索任务记录
 */
async function submitSearch(
  client: PoolClient,
  ids: string[],
  actor?: Actor | null,
) {
  // 获取队列提交锁，保证读取活跃任务、合并写回与插入新任务串行执行
  await queueRepository.lockSubmissions(client);
  const data = await libraryRepository.readLibraryData(client);
  const saved = new Set(data?.tracks.map((track) => track.id));
  if (ids.some((id) => !saved.has(id)))
    throw Object.assign(Error("选中歌曲尚未保存到服务器"), { status: 400 });
  const active = (await searchRepository.activeForMerge(client)).rows;
  const { waiting, tracks, actors } = planSearchSubmission(active, ids, actor);
  let job: ResourceJob;
  if (waiting.length) {
    // 合并进首个可合并任务，并取消其余多余的排队搜索任务
    job = (
      await searchRepository.replaceTracks(client, [
        waiting[0].id,
        JSON.stringify(tracks),
      ])
    ).rows[0];
    for (const extra of waiting.slice(1))
      await searchRepository.cancelMergedJob(client, [extra.id]);
    if (actor)
      await searchRepository.updateTrackActors(client, [
        job.id,
        JSON.stringify(actors),
      ]);
  } else {
    // 所有歌曲均已在活跃任务中排队时直接复用首条活跃任务，否则新建搜索任务
    if (!tracks.length) return active[0];
    job = (
      await searchRepository.insertSearch(client, [
        randomUUID(),
        JSON.stringify(tracks),
      ])
    ).rows[0];
    if (actor)
      await searchRepository.updateActorAndTracks(client, [
        job.id,
        JSON.stringify(actor),
        JSON.stringify(actors),
      ]);
  }
  if (actor)
    await recordActivity(client, actor, "search.submit", {
      jobId: job.id,
      trackIds: ids,
    });
  return job;
}
