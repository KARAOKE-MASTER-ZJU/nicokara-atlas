import { defaultSubscriptionTiming } from "../../domain/schedules/model.ts";
import type {
  MetadataSource,
  ScheduleAction,
  ScheduleConfig,
  ScheduleDraft,
  ScheduleTiming,
  ScheduledTask,
  Schedules,
  SourceInfo,
} from "../../domain/schedules/model.ts";
import { apiRequest, isRecord } from "./http.ts";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const sources = new Set<MetadataSource>(["bandori", "llfans", "fuji"]);
type Row = Record<string, unknown>;

function timing(
  value: unknown,
  fallback: ScheduleTiming = defaultSubscriptionTiming,
): ScheduleTiming {
  const config = isRecord(value) ? value : {};
  const cadence = config.cadence;
  return {
    cadence:
      cadence === "daily" || cadence === "weekly" || cadence === "hourly"
        ? cadence
        : fallback.cadence,
    time:
      typeof config.time === "string" && /^\d{2}:\d{2}$/u.test(config.time)
        ? config.time
        : fallback.time,
    weekday:
      typeof config.weekday === "number" &&
      Number.isInteger(config.weekday) &&
      config.weekday >= 0 &&
      config.weekday <= 6
        ? config.weekday
        : fallback.weekday,
  };
}
function sourceInfo(row: Row): SourceInfo {
  return {
    title: text(row.title),
    kind: text(row.kind),
    ownerName: text(row.ownerName),
    ownerId:
      text(row.ownerId) ||
      (typeof row.ownerId === "number" ? String(row.ownerId) : ""),
    count:
      typeof row.count === "number" && Number.isFinite(row.count)
        ? row.count
        : undefined,
  };
}
function scheduleConfig(value: unknown): ScheduleConfig {
  const row = isRecord(value) ? value : {};
  return {
    ...timing(row),
    source: sources.has(row.source as MetadataSource)
      ? (row.source as MetadataSource)
      : undefined,
    input: text(row.input),
    sourceKind: text(row.sourceKind),
    sourceInfo: isRecord(row.sourceInfo)
      ? sourceInfo(row.sourceInfo)
      : undefined,
    sourceUnavailable: Boolean(row.sourceUnavailable),
    sourceInfoPending: row.sourceInfoPending === true,
    sourceInfoError: text(row.sourceInfoError),
  };
}
function task(row: unknown): ScheduledTask {
  if (
    !isRecord(row) ||
    typeof row.id !== "string" ||
    (row.kind !== "scan" &&
      row.kind !== "metadata" &&
      row.kind !== "subscription")
  ) {
    throw new Error("定时任务格式不正确");
  }
  return {
    id: row.id,
    name: text(row.name),
    kind: row.kind,
    config: scheduleConfig(row.config),
    enabled: row.enabled === true,
    lastStatus: text(row.last_status),
    lastRun: text(row.last_run_at),
    nextRun: text(row.next_run_at),
    summary: isRecord(row.last_result) ? text(row.last_result.summary) : "",
  };
}
export async function readSchedules(): Promise<Schedules> {
  const result = await apiRequest("/schedules", { cache: "no-store" });
  if (!isRecord(result) || !Array.isArray(result.tasks))
    throw new Error("定时任务列表格式不正确");
  const tasks = result.tasks.map(task);
  return {
    tasks,
    subscriptionTiming: timing(
      result.subscriptionTiming,
      tasks.find((item) => item.kind === "subscription")?.config,
    ),
  };
}
export const saveSchedule = (draft: ScheduleDraft) =>
  apiRequest("/schedules", { body: draft });
export const controlSchedule = (id: string, action: ScheduleAction) =>
  apiRequest("/schedules", { body: { id, action } });
export const controlSubscriptions = (
  action: Exclude<ScheduleAction, "delete">,
) => apiRequest("/schedules", { body: { scope: "subscriptions", action } });
