import type { Pool } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { readLibraryData } from "@/modules/library/repository.js";
import {
  checkIdentity,
  resourceCheckEligible,
} from "@/modules/resources/checks/selection.js";
import { createResourceCheck } from "@/modules/resources/checks/service.js";
import { createImportJob } from "@/modules/resources/imports/source.js";
import { executeMetadata } from "./metadata-process.js";
import type { ScheduleResult, ScheduleRow } from "./model.js";
import { refreshSubscriptionInfo } from "./subscriptions/info.js";

async function submitResourceScan(
  pool: Pool,
  actor: Actor,
): Promise<ScheduleResult> {
  const library = await readLibraryData(pool);
  const ids = (library?.videos || [])
    .filter((video) => resourceCheckEligible(video) && checkIdentity(video.url))
    .map((video) => video.id);
  if (!ids.length)
    return {
      status: "completed",
      summary: "曲库中暂无可检查的 Bilibili 资源。",
    };
  const jobIds = new Set<string>();
  const maxPerJob = 20000;
  for (let start = 0; start < ids.length; start += maxPerJob) {
    const job = await createResourceCheck(
      pool,
      ids.slice(start, start + maxPerJob),
      actor,
    );
    jobIds.add(job.id);
  }
  return {
    status: "submitted",
    summary: `已提交 ${ids.length} 个资源到检查队列，检测可用性、同步标题及分 P 顺序，标题变动时重新识别 Vocal 并更新权重。`,
    jobIds: [...jobIds],
    queue: "check",
  };
}

async function submitSubscription(
  pool: Pool,
  task: ScheduleRow,
  actor: Actor,
  refreshInfo: typeof refreshSubscriptionInfo,
): Promise<ScheduleResult> {
  const info = await refreshInfo(pool, task);
  if (info.code === "SOURCE_NOT_FOUND") {
    return {
      status: "failed",
      code: info.code,
      summary: info.error + " 已停止自动更新，已导入资源保留。",
    };
  }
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

/** 按计划类型派工。元数据更新等采集子进程返回报告，订阅和资源巡检则提交队列任务，后续再跟踪结果。 */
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
  switch (task.kind) {
    case "metadata": {
      const result = await runMetadata(task.config.source);
      return {
        status: "completed",
        ...(result || { summary: "来源更新完成，结果已保存到曲库。" }),
      };
    }
    case "subscription":
      return submitSubscription(pool, task, actor, refreshInfo);
    default:
      return submitResourceScan(pool, actor);
  }
}
