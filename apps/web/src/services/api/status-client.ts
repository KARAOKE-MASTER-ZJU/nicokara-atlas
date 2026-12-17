import { apiRequest } from "./http.ts";

// job：外部工作程序（企划导入等）执行的任务
export type RunKind = "subscription" | "availability" | "submission" | "job";

export interface TaskRun {
  readonly id: string;
  readonly kind: RunKind;
  // 访客看不到手动添加的提交人（为 null）
  readonly label: string | null;
  readonly status: "running" | "done" | "failed" | "stopped";
  readonly progress: Readonly<Record<string, number | boolean>>;
  readonly videoCount: number;
  // 失败时访客拿到空字符串，管理员拿到原文
  readonly error: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

export interface QueuedSubscription {
  readonly name: string;
  readonly full: boolean;
}

export interface VocalWorker {
  readonly state: "running" | "paused" | "idle";
  readonly model?: string;
  readonly startedAt: string | null;
  readonly total: number;
  readonly done: number;
  readonly on: number;
  readonly off: number;
  readonly undecided: number;
  readonly failed: number;
  readonly lastSeenAt: string;
}

export interface SiteStatus {
  readonly generatedAt: string;
  readonly service: {
    readonly startedAt: string;
    readonly readOnly: boolean;
    readonly backgroundJobs: boolean;
  };
  readonly bilibili: {
    readonly state: "ok" | "limited";
    readonly until: string | null;
    readonly affected: readonly string[];
  };
  readonly catalog: {
    readonly songs: number;
    readonly videos: number;
    readonly recent: number;
    readonly pending: number;
    readonly unreviewed: number;
    readonly reported: number;
    readonly reviewTotal: number;
    readonly unavailable: number;
    readonly excluded: number;
    readonly dueForCheck: number;
    readonly vocalOn: number;
    readonly vocalOff: number;
    readonly vocalUnknown: number;
  };
  readonly running: readonly TaskRun[];
  readonly queuedSubscriptions: readonly QueuedSubscription[];
  readonly vocalWorkers: readonly VocalWorker[];
  readonly availability: {
    readonly pausedUntil: string | null;
    readonly nextAt: string | null;
  };
  readonly nextSubscription: {
    readonly name: string;
    readonly at: string;
  } | null;
  readonly recent: readonly TaskRun[];
  // 近 24 小时普通账号的修改条数（只有管理员拿得到，其他人为空）
  readonly editors: readonly Editor[];
}

export interface Editor {
  readonly id: string;
  readonly username: string;
  readonly changes: number;
  readonly lastAt: string | null;
  readonly throttledAt: string | null;
  readonly disabled: boolean;
}

/** 管理员停用或恢复一个普通账号 */
export const setUserDisabled = async (id: string, disabled: boolean) =>
  apiRequest("/admin/users/" + encodeURIComponent(id), {
    method: "PATCH",
    body: { disabled },
  });

export interface RunVideo {
  readonly id: string;
  readonly bvid: string;
  readonly page: number;
  readonly title: string;
  readonly partTitle: string;
  readonly status: "pending" | "unreviewed" | "reviewed" | "rejected";
  readonly available: boolean;
  readonly songTitle: string | null;
  readonly songArtists: readonly string[] | null;
}

export const readSiteStatus = async () =>
  (await apiRequest("/status")) as SiteStatus;

export const readRunVideos = async (id: string) =>
  (await apiRequest("/status/runs/" + encodeURIComponent(id))) as {
    run: TaskRun;
    videos: RunVideo[];
  };
