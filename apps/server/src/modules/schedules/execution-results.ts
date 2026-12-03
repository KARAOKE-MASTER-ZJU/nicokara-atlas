import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import * as repository from "./execution-repository.js";
import type { QueueJob, ScheduleResult, ScheduleRow } from "./model.js";
import type { runScheduledTask } from "./run-task.js";
import { markSubscriptionUnavailable } from "./subscriptions/info.js";

/**
 * 执行已认领的定时任务并把结果写回数据库
 * @param pool 数据库连接池
 * @param task 已认领的任务记录
 * @param runTask 任务派发执行函数
 */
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
  // 回写结果若失败需继续向上抛出，让 worker 感知并在重启时恢复该认领记录
  await repository.writeTaskResult(pool, [
    task.id,
    result.status,
    JSON.stringify(result),
  ]);
}

/**
 * 汇总关联队列任务的终态，存在未完成任务时返回 undefined
 * @param jobs 查询到的队列任务状态列表
 * @param expected 原始提交的队列任务数量
 * @returns 汇总后的终态与摘要；仍有任务在执行时返回 undefined
 */
function queueOutcome(jobs: QueueJob[], expected: number) {
  // 只要还有排队中、执行中或已暂停的子任务，就继续保持 submitted 等待状态
  if (jobs.some((job) => ["queued", "running", "paused"].includes(job.status)))
    return;
  const failed = jobs.find((job) => job.status === "failed");
  if (failed) {
    // 识别订阅来源彻底不存在的错误，供上层自动停用订阅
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
  // 队列记录若少于预期数量，说明历史队列记录已被清理
  const summary =
    jobs.length === expected
      ? "本次后台任务已结束，具体处理结果见上方任务记录。"
      : "本次后台任务记录已清理。";
  return { status: "completed", summary } as const;
}

/**
 * 轮询所有已提交到后台队列的定时任务，全部结束后回写最终执行结果
 * @param pool 支持查询的数据库对象
 */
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
    // 订阅来源确认失效时，同步停用该订阅并记录失效信息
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
