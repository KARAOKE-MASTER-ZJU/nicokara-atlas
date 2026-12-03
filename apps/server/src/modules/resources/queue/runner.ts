import type { Pool, PoolClient } from "pg";
import { abortableSleep } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
import type { ImportJob, ResourceJob } from "./model.js";
import { runImportJob } from "@/modules/resources/imports/runner.js";
import { runSearchJob } from "@/modules/resources/search/runner.js";
import * as queueRepository from "./repository.js";

export function automaticPauseExpired(job: ResourceJob, now = Date.now()) {
  return (
    job.status === "paused" &&
    job.retry_not_before != null &&
    new Date(job.retry_not_before).getTime() <= now
  );
}

export function startResourceJobRunner(
  pool: Pool,
  { now = Date.now, tickIntervalMs = 3000, wait = abortableSleep } = {},
) {
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await runNextJob(pool, now, wait);
    } catch (error) {
      console.error("Resource job runner:", (error as Error).message);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(tick, tickIntervalMs);
  timer.unref();
  void tick();
  return timer;
}

/** 优先接手已在运行的任务，其次按创建顺序领取排队任务或已到恢复时间的任务。手动暂停的任务留给用户恢复。领取成功返回任务，未领到则返回 undefined。 */
async function claimNextJob(lease: PoolClient, now: () => number) {
  const dueAt = new Date(now()).toISOString();
  const job = (await queueRepository.readNextJob(lease, [dueAt])).rows[0];
  if (!job) return;
  if (job.status === "paused") {
    if (!automaticPauseExpired(job, now())) return;
    const resumed = await queueRepository.resumeDueJob(lease, [
      job.id,
      new Date(now()).toISOString(),
    ]);
    if (!resumed.rows.length) return;
  }
  if ((await queueRepository.markRunning(lease, [job.id])).rows.length)
    return job;
}

/** 取得搜索与导入共用的执行锁，认领一个任务，再按任务类型交给对应的执行函数。 */
async function runNextJob(
  pool: Pool,
  now: () => number,
  wait: typeof abortableSleep,
) {
  const lease = await pool.connect();
  try {
    // 等待 B 站响应期间用独立连接持有会话锁。写结果另开短事务，曲库行锁只占用到写完为止。
    if (!(await queueRepository.tryRunnerLock(lease)).rows[0].locked) return;
    try {
      const claimed = await claimNextJob(lease, now);
      if (!claimed) return;
      if (claimed.job_type !== "import") await bilibili.policy.resetFailures();
      const job = (await queueRepository.readJob(pool, [claimed.id])).rows[0];
      if (job?.status !== "running") return;
      if (job.job_type === "import")
        await runImportJob(pool, job as ImportJob, { now, wait });
      else await runSearchJob(pool, job, now, wait);
    } finally {
      await queueRepository.releaseRunnerLock(lease);
    }
  } finally {
    lease.release();
  }
}
