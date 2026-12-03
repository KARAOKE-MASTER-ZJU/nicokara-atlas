import type { DatabaseQuery } from "@/infra/db/database.js";
import { bilibili } from "@/infra/bilibili/runtime.js";
import * as queueRepository from "./repository.js";

/**
 * 查询当前主任务及后续排队任务，并附带预计剩余耗时与搜索策略快照
 * @param pool 数据库查询对象
 * @returns 对外展示的任务视图；无历史任务时返回 null
 */
export async function latestResourceJob(pool: DatabaseQuery) {
  // 优先展示活跃任务，没有活跃任务时回退到最近一条已完成/已取消的任务
  const jobs = (await queueRepository.readActiveJobs(pool)).rows;
  const job = jobs[0] || (await queueRepository.readLastJob(pool)).rows[0];
  if (!job) return null;
  // 剥离操作者明细字段，避免暴露内部归属信息
  const { actor, track_actors, ...publicJob } = job;
  // 汇总主列表与重试列表的已完成数和剩余数，估算剩余时间（无历史样本时默认每首 30 秒）
  const completed = (job.completed || 0) + (job.retry_completed || 0);
  const remaining =
    Math.max(0, job.track_ids.length - (job.completed || 0)) +
    Math.max(
      0,
      (job.retry_track_ids?.length || 0) - (job.retry_completed || 0),
    );
  const average =
    completed && job.elapsed_seconds > 0 ? job.elapsed_seconds / completed : 30;
  return {
    ...publicJob,
    estimated_seconds: Math.ceil(remaining * Math.max(2, average)),
    estimate_provisional: !(completed && job.elapsed_seconds > 0),
    queued_jobs: jobs
      .slice(1)
      .map(
        ({ id, status, track_ids, created_at, job_type, source, total }) => ({
          id,
          status,
          track_ids,
          created_at,
          job_type,
          source,
          total,
        }),
      ),
    search_strategy: bilibili.policy.snapshot(),
  };
}

/**
 * 取消指定的资源队列任务，若任务已结束则幂等返回当前记录
 * @param pool 数据库查询对象
 * @param id 任务 ID
 * @returns 更新后或现有的任务记录
 */
export async function cancelResourceJob(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await queueRepository.cancelActiveJob(pool, [id])).rows[0];
  if (row) return row;
  const existing = (await queueRepository.readJob(pool, [id])).rows[0];
  if (!existing) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return existing;
}

/**
 * 暂停或恢复指定的资源队列任务，若状态无需变更则幂等返回当前记录
 * @param pool 数据库查询对象
 * @param id 任务 ID
 * @param paused 为 true 时暂停，为 false 时恢复排队
 * @returns 更新后或现有的任务记录
 */
export async function setResourceJobPaused(
  pool: DatabaseQuery,
  id: unknown,
  paused: boolean,
) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await queueRepository.setPause(pool, paused, [id])).rows[0];
  if (row) return row;
  const existing = (await queueRepository.readJob(pool, [id])).rows[0];
  if (!existing) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return existing;
}
