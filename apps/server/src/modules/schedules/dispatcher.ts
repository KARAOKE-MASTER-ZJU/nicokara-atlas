import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import * as repository from "./execution-repository.js";
import { nextScheduleTime } from "./configuration.js";
import {
  executeClaim,
  refreshSubmittedSchedules,
} from "./execution-results.js";
import { runScheduledTask } from "./run-task.js";
import { refreshPendingSubscriptionInfo } from "./subscriptions/info.js";

/** 找出到期计划，并在标记执行时重新核对状态。用户若刚暂停或修改计划，本轮可能认领不到。 */
async function claimDueTask(pool: DatabaseQuery, skipMetadata: boolean) {
  const {
    rows: [due],
  } = await repository.readDueTask(pool, skipMetadata);
  if (!due) return;
  const {
    rows: [claimed],
  } = await repository.claimTask(pool, [due.id, nextScheduleTime(due.config)]);
  return claimed;
}

/** 驱动一次次调度循环。刷新前次派出的任务结果，再认领下一条到期计划。元数据采集在后台运行，其他类型仍可继续调度。 */
export function createScheduleDispatcher(
  pool: Pool,
  {
    runTask = runScheduledTask,
    refreshPendingInfo = refreshPendingSubscriptionInfo,
  } = {},
) {
  let metadataWork: Promise<void> | null = null;
  let infoWork: Promise<boolean | void> | null = null;
  let failure: unknown;

  function rememberFailure(error: unknown) {
    failure = error;
  }

  // 一次采集可能持续数小时。同一时间只运行一个元数据子进程和一次订阅信息查询。
  function refreshPendingInfoInBackground() {
    if (infoWork) return;
    infoWork = refreshPendingInfo(pool)
      .catch(rememberFailure)
      .finally(() => {
        infoWork = null;
      });
  }

  return {
    async tick() {
      if (failure) throw failure;
      refreshPendingInfoInBackground();
      const skipMetadata = metadataWork !== null;
      await refreshSubmittedSchedules(pool);
      const task = await claimDueTask(pool, skipMetadata);
      if (!task) return false;
      const execution = executeClaim(pool, task, runTask);
      if (task.kind === "metadata") {
        metadataWork = execution.catch(rememberFailure).finally(() => {
          metadataWork = null;
        });
      } else {
        await execution;
      }
      return true;
    },
    async drain() {
      await Promise.all([metadataWork, infoWork]);
      if (failure) throw failure;
    },
  };
}
