import type { BilibiliPart, Weighted } from "@atlas/bilibili";
import type { Job } from "@/infra/jobs/model.js";

// 单个待检查曲库视频资源的定位信息
export interface CheckTarget {
  videoId: string;
  url: string;
  page: number;
}

// 按同一视频稿件（BV/av 号）聚合的一组待检查资源
export interface CheckItem {
  key: string;
  title: string;
  resources: CheckTarget[];
}

// 资源可用性检查任务记录
export interface CheckJob extends Job {
  items: CheckItem[];
  checked: number;
  unavailable: number;
  failed: number;
  skipped: number;
  last_error: string | null;
}

// 包含明确 CID 的已检查分 P 信息
export interface InspectedPage extends BilibiliPart {
  cid: string;
}

// 上游查询判定为可用的视频检查结果
export interface AvailableInspection {
  available: true;
  title?: string;
  pages: InspectedPage[];
  weighted?: Weighted;
}

// 上游查询判定为不可用的视频检查结果
export interface UnavailableInspection {
  available: false;
  reason: string;
  reasonCode?: string;
  code?: number;
}

// 单次上游视频可用性检查的明确结论
export type Inspection = AvailableInspection | UnavailableInspection;

// 检查中断、出错或整组跳过的附加结果字段
export interface InterruptedInspection {
  error?: string;
  skip?: boolean;
  skipped?: number;
}

// 单个检查分组的执行结果（可用/不可用结论或出错/跳过状态）
export type CheckResult =
  | (Inspection & InterruptedInspection)
  | (InterruptedInspection & { available?: never });

// 带游标序号的单个分组检查产出，用于按序提交
export interface CheckEntry {
  index: number;
  key: string;
  result: CheckResult;
  checkedAt?: string;
}
