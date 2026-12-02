import { detectImportSource, parseImportSource } from "@atlas/bilibili";
import type { ScheduleConfig, TaskKind } from "./model.js";

export const invalid = (message: string) =>
  Object.assign(Error(message), { status: 400 });
export type ScheduleInput = {
  kind: TaskKind;
  name?: unknown;
  config?: Partial<ScheduleConfig>;
  id?: string | null;
  sharedTiming?: unknown;
  scope?: unknown;
  action: string;
};

export function validateTiming(cfg: Partial<ScheduleConfig>): ScheduleConfig {
  const cadence = cfg.cadence;
  if (cadence !== "daily" && cadence !== "weekly")
    throw invalid("请选择每天或每周执行");
  const time = cfg.time || "00:00";
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw invalid("执行时间格式不正确");
  const weekday = cfg.weekday ?? 1;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
    throw invalid("请选择星期");
  return { cadence, time, weekday };
}

export function validateSchedule(value: unknown) {
  const input = value as ScheduleInput;
  if (!input || typeof input !== "object") throw invalid("定时任务格式不正确");
  const { kind } = input;
  if (!["scan", "metadata", "subscription"].includes(kind))
    throw invalid("请选择任务类型");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name))
    throw invalid("任务名称应为 1 到 80 个字符");
  const cfg = input.config || {};
  const config = validateTiming(cfg);
  if (kind === "metadata") {
    if (
      cfg.source !== "bandori" &&
      cfg.source !== "llfans" &&
      cfg.source !== "fuji"
    )
      throw invalid("请选择已有元数据来源");
    config.source = cfg.source;
  }
  if (kind === "subscription") {
    if (typeof cfg.input !== "string" || cfg.input.length > 2000)
      throw invalid("请输入收藏夹、合集、UP 主空间链接或 UID");
    let source;
    try {
      source = detectImportSource(cfg.input.trim());
      parseImportSource(source.kind, source.input);
    } catch (error) {
      throw invalid((error as Error).message);
    }
    if (!["favorite", "season", "series", "uploader"].includes(source.kind))
      throw invalid("订阅仅支持 Bilibili 收藏夹、合集或 UP 主全部视频");
    config.input = source.input;
    config.sourceKind = source.kind;
  }
  return { name, kind, config };
}
// All calendar times are Beijing time; execution hosts may use a different zone.
export function nextScheduleTime(
  config: ScheduleConfig,
  after: Date | string | number = new Date(),
) {
  const now = new Date(after).getTime();
  if (!Number.isFinite(now)) throw Error("Invalid schedule date");
  const local = new Date(now + 8 * 3600000);
  if (config.cadence === "hourly") {
    local.setUTCMinutes(0, 0, 0);
    local.setUTCHours(local.getUTCHours() + 1);
  } else {
    const [hour, minute] = config.time.split(":").map(Number);
    local.setUTCHours(hour, minute, 0, 0);
    if (config.cadence === "weekly")
      local.setUTCDate(
        local.getUTCDate() + ((config.weekday - local.getUTCDay() + 7) % 7),
      );
    if (local.getTime() - 8 * 3600000 <= now)
      local.setUTCDate(
        local.getUTCDate() + (config.cadence === "weekly" ? 7 : 1),
      );
  }
  return new Date(local.getTime() - 8 * 3600000).toISOString();
}
