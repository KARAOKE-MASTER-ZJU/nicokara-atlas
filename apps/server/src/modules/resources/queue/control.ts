import type { DatabaseQuery } from "../../../infra/db/database.js";
import { bilibili } from "../../../infra/bilibili/runtime.js";
import * as queueRepository from "./repository.js";

export async function latestResourceJob(pool: DatabaseQuery) {
  const jobs = (await queueRepository.readActiveJobs(pool)).rows;
  const job = jobs[0] || (await queueRepository.readLastJob(pool)).rows[0];
  if (!job) return null;
  const { actor, track_actors, ...publicJob } = job;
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

export async function cancelResourceJob(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await queueRepository.cancelActiveJob(pool, [id])).rows[0];
  if (row) return row;
  const existing = (await queueRepository.readJob(pool, [id])).rows[0];
  if (!existing) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return existing;
}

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
