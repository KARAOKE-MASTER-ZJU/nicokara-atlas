import type { BilibiliFailure, SourceKind } from "@atlas/bilibili";
import type { Actor } from "@/modules/accounts/model.js";

export type TaskKind = "scan" | "metadata" | "subscription";
export type MetadataSource = "bandori" | "llfans" | "fuji";
export type QueueTable = "resource_check_jobs" | "resource_search_jobs";

export interface SourceInfo {
  title: string;
  ownerName: string;
  ownerId: string;
  kind: SourceKind;
  count: number | null;
  collectedAt: string;
}

export interface ScheduleConfig {
  cadence: "hourly" | "daily" | "weekly";
  time: string;
  weekday: number;
  source?: MetadataSource;
  input?: string;
  sourceKind?: SourceKind;
  sourceInfo?: SourceInfo;
  sourceInfoPending?: boolean;
  sourceUnavailable?: BilibiliFailure;
}

export interface ScheduleResult {
  status: "completed" | "submitted" | "failed" | "cancelled";
  summary: string;
  queue?: "resource" | "check";
  jobIds?: string[];
  code?: string;
}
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
export interface QueueJob {
  status: string;
  failures?: BilibiliFailure[];
}
