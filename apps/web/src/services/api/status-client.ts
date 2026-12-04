import { apiRequest } from "./http.ts";

// job：外部工作程序（企划导入等）执行的任务
export type RunKind = "subscription" | "availability" | "submission" | "job";

export interface TaskRun {
  readonly id: string;
  readonly kind: RunKind;
  // 访客看不到手动添加的提交人（为 null）
  readonly label: string | null;
  readonly status: "running" | "done" | "failed";
  readonly progress: Readonly<Record<string, number>>;
  readonly videoCount: number;
  // 失败时访客拿到空字符串，管理员拿到原文
  readonly error: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

export interface SiteStatus {
  readonly generatedAt: string;
  readonly service: {
    readonly startedAt: string;
    readonly readOnly: boolean;
    readonly backgroundJobs: boolean;
  };
  readonly bilibili: {
    readonly state: "ok" | "slow" | "limited";
    readonly intervalSeconds: readonly number[];
    readonly until: string | null;
  };
  readonly catalog: {
    readonly songs: number;
    readonly videos: number;
    readonly recent: number;
    readonly pending: number;
    readonly unreviewed: number;
    readonly reported: number;
    readonly unavailable: number;
    readonly excluded: number;
    readonly dueForCheck: number;
  };
  readonly running: readonly TaskRun[];
  readonly availability: {
    readonly pausedUntil: string | null;
    readonly nextAt: string | null;
  };
  readonly nextSubscription: {
    readonly name: string;
    readonly at: string;
  } | null;
  readonly recent: readonly TaskRun[];
}

export interface RunVideo {
  readonly id: string;
  readonly bvid: string;
  readonly page: number;
  readonly title: string;
  readonly partTitle: string;
  readonly review: "pending" | "unreviewed" | "reviewed" | "rejected";
  readonly available: boolean;
  readonly songTitle: string | null;
  readonly songArtist: string | null;
}

export const readSiteStatus = async () =>
  (await apiRequest("/status")) as SiteStatus;

export const readRunVideos = async (id: string) =>
  (await apiRequest("/status/runs/" + encodeURIComponent(id))) as {
    run: TaskRun;
    videos: RunVideo[];
  };
