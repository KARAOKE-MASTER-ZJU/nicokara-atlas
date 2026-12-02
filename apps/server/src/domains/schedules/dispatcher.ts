import type { Pool } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { ScheduleResult, ScheduleRow } from "./model.js";
import { executeMetadata } from "./metadata-process.js";
import * as libraryRepository from "../../modules/library/repository.js";
import * as repository from "./repository.js";
import { checkIdentity } from "../../modules/resources/checks/selection.js";
import { createResourceCheck } from "../../modules/resources/checks/service.js";
import { createImportJob } from "../../modules/resources/imports/source.js";
import { nextScheduleTime } from "./service.js";
import { resourceCheckEligible } from "../../modules/resources/checks/selection.js";
import {
  refreshSubscriptionInfo,
  markSubscriptionUnavailable,
  refreshPendingSubscriptionInfo,
} from "./subscription-info.js";

export async function runScheduledTask(
  pool: Pool,
  task: ScheduleRow,
  { runMetadata = executeMetadata, refreshInfo = refreshSubscriptionInfo } = {},
): Promise<ScheduleResult> {
  const actor = task.actor || {
    id: "scheduler",
    username: "系统定时任务",
    kind: "system",
  };
  if (task.kind === "metadata") {
    const result = await runMetadata(task.config.source!);
    return {
      status: "completed",
      ...(result || { summary: "来源更新完成，结果已保存到曲库。" }),
    };
  }
  if (task.kind === "subscription") {
    const info = await refreshInfo(pool, task);
    if (info.code === "SOURCE_NOT_FOUND")
      return {
        status: "failed",
        code: info.code,
        summary: info.error + " 已停止自动更新，已导入资源保留。",
      };
    const job = await createImportJob(
      pool,
      { kind: task.config.sourceKind, input: task.config.input },
      actor,
    );
    return {
      status: "submitted",
      summary: "已加入链接录入队列；匹配不确定的资源进入待手动核对。",
      jobIds: [job.id],
      queue: "resource",
    };
  }
  const data = await libraryRepository.readLibraryData(pool);
  const ids = (data?.videos || [])
    .filter((v) => resourceCheckEligible(v) && checkIdentity(v.url))
    .map((v) => v.id);
  if (!ids.length)
    return {
      status: "completed",
      summary: "曲库中暂无可检查的 Bilibili 资源。",
    };
  const jobIds = [];
  for (let start = 0; start < ids.length; start += 20000) {
    const job = await createResourceCheck(
      pool,
      ids.slice(start, start + 20000),
      actor,
    );
    jobIds.push(job.id);
  }
  return {
    status: "submitted",
    summary: `已提交 ${ids.length} 个资源到检查队列，检测可用性、同步标题及分 P 顺序，标题变动时重新识别 Vocal 并更新权重。`,
    jobIds: [...new Set(jobIds)],
    queue: "check",
  };
}
export async function refreshSubmittedSchedules(pool: DatabaseQuery) {
  const pending = (await repository.readSubmittedTasks(pool)).rows;
  for (const task of pending) {
    const ids = task.last_result?.jobIds;
    if (!ids?.length) continue;
    const table =
      task.last_result!.queue === "check"
        ? "resource_check_jobs"
        : "resource_search_jobs";
    const jobs = (await repository.readQueueStates(pool, table, [ids])).rows;
    if (jobs.some((j) => ["queued", "running", "paused"].includes(j.status)))
      continue;
    const cancelled = jobs.some((j) => j.status === "cancelled");
    const failed = jobs.find((j) => j.status === "failed"),
      missing = failed?.failures?.find((f) => f.code === "SOURCE_NOT_FOUND");
    if (missing && task.kind === "subscription")
      await markSubscriptionUnavailable(pool, task, missing);
    const status = failed ? "failed" : cancelled ? "cancelled" : "completed";
    const result = {
      ...task.last_result,
      status,
      ...(missing ? { code: missing.code } : {}),
      summary: missing
        ? missing.message + " 已停止自动更新，已导入资源保留。"
        : failed
          ? "本次后台任务失败，请检查来源后重试。"
          : cancelled
            ? "本次后台任务已中断。"
            : jobs.length === ids.length
              ? "本次后台任务已结束，具体处理结果见上方任务记录。"
              : "本次后台任务记录已清理。",
    };
    await repository.writeSubmittedResult(pool, [
      task.id,
      status,
      JSON.stringify(result),
    ]);
  }
}
export async function scheduleTick(
  pool: Pool,
  {
    runTask = runScheduledTask,
    skipMetadata = false,
    dispatchMetadata,
  }: {
    runTask?: typeof runScheduledTask;
    skipMetadata?: boolean;
    dispatchMetadata?: (run: () => Promise<void>) => void;
  } = {},
) {
  await refreshSubmittedSchedules(pool);
  const row = (await repository.readDueTask(pool, skipMetadata)).rows[0];
  if (!row) return false;
  // Worker owns a process-wide advisory lock; API actions lock this row independently.
  const claimed = (
    await repository.claimTask(pool, [row.id, nextScheduleTime(row.config)])
  ).rows[0];
  if (!claimed) return false;
  const complete = async () => {
    let result;
    try {
      result = await runTask(pool, claimed);
    } catch (error) {
      console.error(
        "Scheduled task failed:",
        claimed.id,
        (error as Error).message,
      );
      result = {
        status: "failed",
        summary: "执行失败，请检查来源或网络后重试。",
      };
    }
    await repository.writeTaskResult(pool, [
      claimed.id,
      result.status,
      JSON.stringify(result),
    ]);
  };
  if (claimed.kind === "metadata" && dispatchMetadata)
    dispatchMetadata(complete);
  else await complete();
  return true;
}
export function createScheduleDispatcher(
  pool: Pool,
  {
    runTask = runScheduledTask,
    refreshPendingInfo = refreshPendingSubscriptionInfo,
  } = {},
) {
  let metadataWork: Promise<void> | null = null,
    infoWork: Promise<boolean | void> | null = null,
    failure: unknown = null;
  return {
    async tick() {
      if (failure) throw failure;
      if (!infoWork)
        infoWork = refreshPendingInfo(pool)
          .catch((error) => {
            failure = error;
          })
          .finally(() => {
            infoWork = null;
          });
      return scheduleTick(pool, {
        runTask,
        skipMetadata: !!metadataWork,
        dispatchMetadata: (operation) => {
          metadataWork = operation()
            .catch((error) => {
              failure = error;
            })
            .finally(() => {
              metadataWork = null;
            });
        },
      });
    },
    async drain() {
      await Promise.all([metadataWork, infoWork]);
      if (failure) throw failure;
    },
  };
}
