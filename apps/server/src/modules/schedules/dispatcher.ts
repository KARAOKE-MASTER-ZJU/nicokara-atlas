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

/**
 * 查询并原子认领下一条到期任务，认领时复核状态并写入下次执行时间
 * @param pool 支持查询的数据库对象
 * @param skipMetadata 是否跳过元数据任务（已有元数据子进程在后台运行时为 true）
 * @returns 成功认领的任务行；无到期任务或状态已变化时返回 undefined
 */
async function claimDueTask(pool: DatabaseQuery, skipMetadata: boolean) {
  const {
    rows: [due],
  } = await repository.readDueTask(pool, skipMetadata);
  if (!due) return;
  // CAS 式更新：若期间用户暂停或修改了任务，认领返回空行
  const {
    rows: [claimed],
  } = await repository.claimTask(pool, [due.id, nextScheduleTime(due.config)]);
  return claimed;
}

/**
 * 创建定时任务调度器，负责逐轮刷新已提交任务结果、补拉订阅元信息并派发到期任务
 * @param pool 数据库连接池
 * @param options 可选依赖注入（用于测试替换任务执行器与订阅元信息刷新器）
 * @returns 包含单轮调度 tick() 与等待后台任务收敛 drain() 的调度器实例
 */
export function createScheduleDispatcher(
  pool: Pool,
  {
    runTask = runScheduledTask,
    refreshPendingInfo = refreshPendingSubscriptionInfo,
  } = {},
) {
  // 同一时间仅允许一个元数据采集子进程和一次订阅信息查询在后台运行
  let metadataWork: Promise<void> | null = null;
  let infoWork: Promise<boolean | void> | null = null;
  // 缓存后台未捕获异常，在下次 tick 或 drain 时向上抛出
  let failure: unknown;

  function rememberFailure(error: unknown) {
    failure = error;
  }

  // 在后台异步补拉一条待刷新元信息的订阅任务，不阻塞主调度循环
  function refreshPendingInfoInBackground() {
    if (infoWork) return;
    infoWork = refreshPendingInfo(pool)
      .catch(rememberFailure)
      .finally(() => {
        infoWork = null;
      });
  }

  return {
    // 执行一轮调度：先同步已提交队列任务结果，再尝试认领并派发一条到期任务
    async tick() {
      if (failure) throw failure;
      refreshPendingInfoInBackground();
      const skipMetadata = metadataWork !== null;
      await refreshSubmittedSchedules(pool);
      const task = await claimDueTask(pool, skipMetadata);
      if (!task) return false;
      const execution = executeClaim(pool, task, runTask);
      // 元数据采集可能耗时数小时，放入后台执行以免阻塞其他类型的定时任务
      if (task.kind === "metadata") {
        metadataWork = execution.catch(rememberFailure).finally(() => {
          metadataWork = null;
        });
      } else {
        await execution;
      }
      return true;
    },
    // 等待当前所有后台异步任务完成并抛出期间记录的异常
    async drain() {
      await Promise.all([metadataWork, infoWork]);
      if (failure) throw failure;
    },
  };
}
