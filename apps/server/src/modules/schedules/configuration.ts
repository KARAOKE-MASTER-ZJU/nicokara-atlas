import { detectImportSource, parseImportSource } from "@atlas/bilibili";
import type { ScheduleConfig, TaskKind } from "./model.js";

/**
 * 构造 HTTP 400 参数校验错误
 * @param message 面向用户的错误提示
 * @returns 带 status=400 属性的 Error 对象
 */
export const invalid = (message: string) =>
  Object.assign(Error(message), { status: 400 });

// 定时任务保存或控制接口的请求载荷结构
export type ScheduleInput = {
  kind: TaskKind;
  name?: unknown;
  config?: Partial<ScheduleConfig>;
  id?: string | null;
  sharedTiming?: unknown;
  scope?: unknown;
  action: string;
};

/**
 * 校验并规范化定时任务的执行周期与时间配置
 * @param cfg 待校验的部分调度配置
 * @returns 规范化后的调度时间配置（周期、HH:mm 时间、星期几）
 */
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

/**
 * 校验完整的定时任务创建/编辑请求，并按任务类型解析专属配置
 * @param value 外部传入的原始请求体
 * @returns 校验后的任务名称、类型及规范化配置
 */
export function validateSchedule(value: unknown) {
  const input = value as ScheduleInput;
  if (!input || typeof input !== "object") throw invalid("定时任务格式不正确");
  const { kind } = input;
  if (!["scan", "metadata", "subscription"].includes(kind))
    throw invalid("请选择任务类型");
  // 限制任务名长度并禁止控制字符
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name))
    throw invalid("任务名称应为 1 到 80 个字符");
  const cfg = input.config || {};
  const config = validateTiming(cfg);
  // 元数据任务校验固定来源标识
  if (kind === "metadata") {
    if (
      cfg.source !== "bandori" &&
      cfg.source !== "llfans" &&
      cfg.source !== "fuji"
    )
      throw invalid("请选择已有元数据来源");
    config.source = cfg.source;
  }
  // 订阅任务解析并限制为 Bilibili 收藏夹、合集或 UP 主空间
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

/**
 * 按北京时间（UTC+8）计算严格晚于基准时间的下一次触发时间
 * @param config 定时调度配置
 * @param after 基准时间，默认当前时刻
 * @returns UTC ISO 格式的下一次执行时间字符串
 */
export function nextScheduleTime(
  config: ScheduleConfig,
  after: Date | string | number = new Date(),
) {
  const now = new Date(after).getTime();
  if (!Number.isFinite(now)) throw Error("Invalid schedule date");
  // 将时间戳偏移到 UTC+8，使排期不受服务器宿主时区影响
  const local = new Date(now + 8 * 3600000);
  if (config.cadence === "hourly") {
    local.setUTCMinutes(0, 0, 0);
    local.setUTCHours(local.getUTCHours() + 1);
  } else {
    const [hour, minute] = config.time.split(":").map(Number);
    local.setUTCHours(hour, minute, 0, 0);
    // 每周任务对齐到目标星期几（0=周日 ~ 6=周六）
    if (config.cadence === "weekly")
      local.setUTCDate(
        local.getUTCDate() + ((config.weekday - local.getUTCDay() + 7) % 7),
      );
    // 若计算结果未晚于当前时间，则顺延到下一周期
    if (local.getTime() - 8 * 3600000 <= now)
      local.setUTCDate(
        local.getUTCDate() + (config.cadence === "weekly" ? 7 : 1),
      );
  }
  return new Date(local.getTime() - 8 * 3600000).toISOString();
}
