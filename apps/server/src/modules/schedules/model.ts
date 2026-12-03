import type { BilibiliFailure, SourceKind } from "@atlas/bilibili";
import type { Actor } from "@/modules/accounts/model.js";

// 定时任务类型：资源可用性扫描 / 元数据同步 / Bilibili 收藏集订阅
export type TaskKind = "scan" | "metadata" | "subscription";
// 支持自动同步的元数据来源
export type MetadataSource = "bandori" | "llfans" | "fuji";
// 定时任务投递到的后台队列表名
export type QueueTable = "resource_check_jobs" | "resource_search_jobs";

// 订阅来源（收藏夹、合集、UP 主空间）的元信息快照
export interface SourceInfo {
  title: string;
  ownerName: string;
  ownerId: string;
  kind: SourceKind;
  count: number | null;
  collectedAt: string;
}

// 定时任务配置（存储在 scheduled_tasks.config JSONB 中）
export interface ScheduleConfig {
  cadence: "hourly" | "daily" | "weekly";
  time: string;
  weekday: number;
  source?: MetadataSource;
  input?: string;
  sourceKind?: SourceKind;
  sourceInfo?: SourceInfo;
  // 标记来源信息待调度器后台异步拉取
  sourceInfoPending?: boolean;
  // 记录来源确认失效后的失败原因，存在该字段时任务不再自动调度
  sourceUnavailable?: BilibiliFailure;
}

// 单次调度执行结果摘要
export interface ScheduleResult {
  status: "completed" | "submitted" | "failed" | "cancelled";
  summary: string;
  queue?: "resource" | "check";
  jobIds?: string[];
  code?: string;
}

// scheduled_tasks 表行结构
export interface ScheduleRow {
  id: string;
  name: string;
  kind: TaskKind;
  config: ScheduleConfig;
  actor: Actor | null;
  requested: boolean;
  enabled: boolean;
  next_run_at: Date;
  last_run_at: Date | null;
  last_status: ScheduleResult["status"] | "running" | null;
  last_result: ScheduleResult | null;
  created_at: Date;
  updated_at: Date;
}

// 后台队列任务状态查询结果
export interface QueueJob {
  status: string;
  failures?: BilibiliFailure[];
}
