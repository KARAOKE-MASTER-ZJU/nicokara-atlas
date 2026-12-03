import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import * as repository from "./execution-repository.js";
import type { QueueJob, ScheduleResult, ScheduleRow } from "./model.js";
import type { runScheduledTask } from "./run-task.js";
import { markSubscriptionUnavailable } from "./subscriptions/info.js";

export async function executeClaim(
  pool: Pool,
  task: ScheduleRow,
  runTask: typeof runScheduledTask,
) {
  let result: ScheduleResult;
  try {
    result = await runTask(pool, task);
  } catch (error) {
    console.error("Scheduled task failed:", task.id, (error as Error).message);
    result = {
      status: "failed",
      summary: "执行失败，请检查来源或网络后重试。",
    };
  }
  // A failed result write must reach the worker: on restart it recovers the claim.
  await repository.writeTaskResult(pool, [
    task.id,
    result.status,
    JSON.stringify(result),
  ]);
}

function queueOutcome(jobs: QueueJob[], expected: number) {
  if (jobs.some((job) => ["queued", "running", "paused"].includes(job.status)))
    return;
  const failed = jobs.find((job) => job.status === "failed");
  if (failed) {
    const missing = failed.failures?.find(
      (failure) => failure.code === "SOURCE_NOT_FOUND",
    );
    const summary = missing
      ? missing.message + " 已停止自动更新，已导入资源保留。"
      : "本次后台任务失败，请检查来源后重试。";
    return { status: "failed", summary, missing } as const;
  }
  if (jobs.some((job) => job.status === "cancelled"))
    return { status: "cancelled", summary: "本次后台任务已中断。" } as const;
  const summary =
    jobs.length === expected
      ? "本次后台任务已结束，具体处理结果见上方任务记录。"
      : "本次后台任务记录已清理。";
  return { status: "completed", summary } as const;
}

/** 按上次保存的任务 ID 查询队列。还有任务未结束就保留「已提交」，全部结束后再回写本次调度结果。 */
export async function refreshSubmittedSchedules(pool: DatabaseQuery) {
  const { rows: tasks } = await repository.readSubmittedTasks(pool);
  for (const task of tasks) {
    const submitted = task.last_result;
    if (!submitted?.jobIds?.length) continue;
    const table =
      submitted.queue === "check"
        ? "resource_check_jobs"
        : "resource_search_jobs";
    const { rows: jobs } = await repository.readQueueStates(pool, table, [
      submitted.jobIds,
    ]);
    const outcome = queueOutcome(jobs, submitted.jobIds.length);
    if (!outcome) continue;
    const missing = outcome.status === "failed" ? outcome.missing : undefined;
    if (missing && task.kind === "subscription")
      await markSubscriptionUnavailable(pool, task, missing);
    const result = {
      ...submitted,
      status: outcome.status,
      ...(missing ? { code: missing.code } : {}),
      summary: outcome.summary,
    };
    await repository.writeSubmittedResult(pool, [
      task.id,
      result.status,
      JSON.stringify(result),
    ]);
  }
}
