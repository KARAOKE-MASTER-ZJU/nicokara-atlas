import type { Actor } from "@/modules/accounts/model.js";

// 后台异步任务的通用生命周期状态
export type JobStatus =
  "queued" | "running" | "paused" | "completed" | "cancelled" | "failed";

// 后台任务记录的公共字段结构
export interface Job extends Record<string, unknown> {
  id: string; // 任务唯一标识
  status: JobStatus; // 当前状态
  completed: number; // 已完成子项数量
  actor: Actor | null; // 发起该任务的操作者
  current_title: string | null; // 当前正在处理的条目名称
  created_at: Date; // 任务创建时间
  elapsed_seconds: number; // 累计执行耗时（秒）
}
