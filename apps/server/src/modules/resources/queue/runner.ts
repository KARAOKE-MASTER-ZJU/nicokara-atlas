import type { Pool, PoolClient } from "pg";
import { abortableSleep } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
import type { ImportJob, ResourceJob } from "./model.js";
import { runImportJob } from "@/modules/resources/imports/runner.js";
import { runSearchJob } from "@/modules/resources/search/runner.js";
import * as queueRepository from "./repository.js";

/**
 * 判断自动暂停的任务是否已过冷却恢复时间
 * @param job 资源任务记录
 * @param now 当前时间戳（毫秒）
 * @returns 已到恢复时间时返回 true
 */
export function automaticPauseExpired(job: ResourceJob, now = Date.now()) {
  return (
    job.status === "paused" &&
    job.retry_not_before != null &&
    new Date(job.retry_not_before).getTime() <= now
  );
}

/**
 * 启动资源队列后台轮询器，定时领取并执行搜索或导入任务
 * @param pool 数据库连接池
 * @param options 可选的时钟、轮询间隔和等待实现（便于测试注入）
 * @returns 后台定时器句柄
 */
export function startResourceJobRunner(
  pool: Pool,
  { now = Date.now, tickIntervalMs = 3000, wait = abortableSleep } = {},
) {
  let busy = false;
  async function tick() {
    // 防止上一轮执行尚未结束时重入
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

/**
 * 从队列中认领下一条待执行任务，优先接管运行中的任务并自动唤醒到期任务
 * @param lease 持有执行器会话锁的数据库连接
 * @param now 获取当前毫秒时间戳的函数
 * @returns 成功认领的任务记录，无可领任务时返回 undefined
 */
async function claimNextJob(lease: PoolClient, now: () => number) {
  const dueAt = new Date(now()).toISOString();
  const job = (await queueRepository.readNextJob(lease, [dueAt])).rows[0];
  if (!job) return;
  // 仅自动恢复带有冷却截止时间且已到期的暂停任务；手动暂停（retry_not_before 为空）保持暂停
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

/**
 * 获取搜索与导入共用的会话级执行锁，认领任务后按类型分发给对应执行器
 * @param pool 数据库连接池
 * @param now 获取当前毫秒时间戳的函数
 * @param wait 可中止的等待函数
 */
async function runNextJob(
  pool: Pool,
  now: () => number,
  wait: typeof abortableSleep,
) {
  const lease = await pool.connect();
  try {
    // 独立连接持有会话级咨询锁贯穿整个上游请求期间；结果写库另开短事务，避免长事务占用曲库行锁
    if (!(await queueRepository.tryRunnerLock(lease)).rows[0].locked) return;
    try {
      const claimed = await claimNextJob(lease, now);
      if (!claimed) return;
      // 开始搜索任务前重置风控失败计数，避免历史退避影响新任务
      if (claimed.job_type !== "import") await bilibili.policy.resetFailures();
      // 重读一次最新任务状态，确认认领后未被并发暂停或取消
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
