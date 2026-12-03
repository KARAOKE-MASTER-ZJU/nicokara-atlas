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

async function runNextJob(
  pool: Pool,
  now: () => number,
  wait: typeof abortableSleep,
) {
  const lease = await pool.connect();
  try {
    // This is a session lock. Hold its connection through the upstream requests;
    // the short result transactions can then use another connection and release their row locks.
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
