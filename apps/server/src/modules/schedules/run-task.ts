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

/**
 * 筛选曲库中符合条件的 Bilibili 视频并分批提交到资源有效性检查队列
 * @param pool 数据库连接池
 * @param actor 执行本次扫描的操作者身份
 * @returns 已完成（无可检资源）或已提交队列的调度结果
 */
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
  // 按单任务 20000 条上限切片提交，避免单个检查任务过大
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

/**
 * 刷新订阅来源元信息并提交链接录入队列任务
 * @param pool 数据库连接池
 * @param task 订阅定时任务行
 * @param actor 执行本次订阅同步的操作者身份
 * @param refreshInfo 订阅元信息刷新函数
 * @returns 来源失效时返回失败结果，否则返回已提交队列的调度结果
 */
async function submitSubscription(
  pool: Pool,
  task: ScheduleRow,
  actor: Actor,
  refreshInfo: typeof refreshSubscriptionInfo,
): Promise<ScheduleResult> {
  // 提交录入前先刷新来源元信息；确认来源不存在时直接终止并保持停用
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

/**
 * 按定时任务类型分发执行：元数据同步等待子进程返回报告，订阅与扫描提交至对应队列
 * @param pool 数据库连接池
 * @param task 已认领的定时任务行
 * @param options 可选依赖注入（元数据执行器与订阅元信息刷新器）
 * @returns 本次调度的执行或提交结果
 */
export async function runScheduledTask(
  pool: Pool,
  task: ScheduleRow,
  { runMetadata = executeMetadata, refreshInfo = refreshSubscriptionInfo } = {},
): Promise<ScheduleResult> {
  // 自动定时触发无人工操作者时，回退为系统默认身份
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
