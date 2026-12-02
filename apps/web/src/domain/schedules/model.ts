export type ScheduleKind = "scan" | "metadata" | "subscription";
export type MetadataSource = "bandori" | "llfans" | "fuji";
export type ScheduleAction = "enable" | "disable" | "run" | "delete";

export interface ScheduleTiming {
  cadence: "daily" | "weekly" | "hourly";
  time: string;
  weekday: number;
}
export interface SourceInfo {
  title: string;
  kind: string;
  ownerId: string;
  ownerName: string;
  count?: number;
}
export interface ScheduleConfig extends ScheduleTiming {
  source?: MetadataSource;
  input?: string;
  sourceKind?: string;
  sourceInfo?: SourceInfo;
  sourceUnavailable?: boolean;
  sourceInfoPending?: boolean;
  sourceInfoError?: string;
}
export interface ScheduledTask {
  id: string;
  name: string;
  kind: ScheduleKind;
  config: ScheduleConfig;
  enabled: boolean;
  lastStatus: string;
  lastRun: string;
  nextRun: string;
  summary: string;
}
export interface Schedules {
  tasks: readonly ScheduledTask[];
  subscriptionTiming: ScheduleTiming;
}
export type ScheduleDraft = { name: string; config: ScheduleConfig } & (
  | { kind: "scan" | "metadata"; id: string; sharedTiming?: never }
  | { kind: "subscription"; id?: never; sharedTiming: boolean }
);

export const weekdays = [
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
];
export const metadataSources = {
  bandori: "BanG Dream! 歌曲数据库同步",
  llfans: "Love Live! 数据库更新",
  fuji: "アイドルマスター数据库更新",
} satisfies Record<MetadataSource, string>;
export const defaultSubscriptionTiming: ScheduleTiming = {
  cadence: "daily",
  weekday: 1,
  time: "05:00",
};

export function scheduleFrequency(config: ScheduleTiming) {
  if (config.cadence === "hourly") return "每小时整点";
  return (
    (config.cadence === "weekly"
      ? (weekdays[config.weekday] ?? weekdays[1])
      : "每天") +
    " " +
    config.time
  );
}
const date = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export function scheduleDate(value: string) {
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? date.format(instant) : "未执行";
}
export function taskRunning(task: ScheduledTask) {
  return task.lastStatus === "running" || task.lastStatus === "submitted";
}

const states: Record<string, string> = {
  running: "正在执行",
  submitted: "进行中",
  completed: "已结束",
  failed: "执行失败",
  cancelled: "已中断",
};
export function scheduleStatus(task: ScheduledTask) {
  return task.config.sourceUnavailable
    ? "来源已失效 · 已停止更新"
    : (states[task.lastStatus] ?? "未执行");
}
export function scheduleTitle(task: ScheduledTask) {
  return task.kind === "subscription"
    ? task.config.sourceInfo?.title || task.name
    : task.name;
}
export function maintenanceOrder(task: ScheduledTask) {
  return task.kind === "scan"
    ? 0
    : 1 +
        Math.max(
          0,
          Object.keys(metadataSources).indexOf(task.config.source ?? ""),
        );
}

export function subscriptionSource(config: ScheduleConfig) {
  const info = config.sourceInfo,
    input = config.input ?? "",
    kind = config.sourceKind || info?.kind;
  const uploader = kind === "uploader";
  const owner =
    info?.ownerId ||
    (uploader
      ? input.match(
          /^(?:https?:\/\/space\.bilibili\.com\/)?([1-9]\d*)(?:[/?#]|$)/iu,
        )?.[1]
      : "");
  const ownerId = owner && /^[1-9]\d*$/u.test(owner) ? owner : "";
  return {
    title: uploader ? "UP 主全部视频" : kind === "favorite" ? "收藏夹" : "合集",
    ownerName: info?.ownerName || (ownerId ? "UID " + ownerId : "UP 主待确认"),
    ownerUrl: ownerId ? "https://space.bilibili.com/" + ownerId : undefined,
    count:
      info?.count === undefined
        ? ""
        : info.count + (uploader ? " 个投稿（筛选前）" : " 个视频"),
    url:
      uploader && ownerId
        ? "https://space.bilibili.com/" + ownerId + "/upload/video"
        : input,
    linkTitle: uploader ? "查看全部投稿" : "查看收藏集",
    uploader,
  };
}

export function editableSchedule(
  task: ScheduledTask,
): ScheduleDraft | undefined {
  const {
    id,
    name,
    kind,
    config: { cadence, time, weekday, source },
  } = task;
  if (kind !== "subscription")
    return { id, name, kind, config: { cadence, time, weekday, source } };
}

export function newSubscription(
  timing: ScheduleTiming,
  sharedTiming = false,
): ScheduleDraft {
  return {
    name: "订阅收藏集更新",
    kind: "subscription",
    sharedTiming,
    config: { ...timing },
  };
}
