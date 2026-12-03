import type { BilibiliClient, BilibiliFailure } from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow } from "@/modules/schedules/model.js";
import * as repository from "./repository.js";
import { detectImportSource } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
/**
 * 解析并向 Bilibili 拉取订阅来源的标题、UP 主等元信息
 * @param input 订阅来源链接或 UID
 * @param options 可选依赖注入（来源读取方法与取消信号）
 * @returns 解析到的来源元信息对象
 */
export async function resolveSubscriptionInfo(
  input: string,
  {
    read = bilibili.readSourcePage,
    signal,
  }: { read?: BilibiliClient["readSourcePage"]; signal?: AbortSignal } = {},
) {
  const source = detectImportSource(input);
  if (!["favorite", "season", "series", "uploader"].includes(source.kind))
    throw Error("订阅仅支持收藏夹、合集或 UP 主全部视频");
  // 上游排队与限流冷却耗时可能超过 20 秒，单次网络请求超时由 fetchUpstream 内部按 15 秒控制
  const { status, body } = await read({ ...source, metadata: true, signal });
  if (status !== 200)
    throw Object.assign(Error(body.message || "订阅来源信息解析失败"), {
      code: body.code,
      retryable: body.retryable,
      upstreamCode: body.upstreamCode,
    });
  if (!body.sourceInfo?.title) throw Error("订阅来源信息缺少名称");
  return body.sourceInfo;
}

/**
 * 将确认不存在的订阅来源标记为不可用并自动停用对应定时任务
 * @param pool 支持查询的数据库对象
 * @param row 订阅任务 ID 与配置
 * @param error Bilibili 上游返回的失效错误详情
 */
export async function markSubscriptionUnavailable(
  pool: DatabaseQuery,
  row: Pick<ScheduleRow, "id" | "config">,
  error: BilibiliFailure,
) {
  const failure = {
    code: "SOURCE_NOT_FOUND",
    message: error.message,
    upstreamCode: error.upstreamCode,
    detectedAt: new Date().toISOString(),
  };
  await repository.disableMissingSubscription(pool, [
    row.id,
    error.message,
    JSON.stringify(failure),
    row.config.input,
  ]);
}

/**
 * 刷新单条订阅任务的来源元信息并写回数据库；确认失效时停用任务，临时错误仅记录错误信息
 * @param pool 支持查询的数据库对象
 * @param row 订阅任务 ID 与配置
 * @param options 可选依赖注入（元信息解析函数）
 * @returns 刷新结果（包含最新 sourceInfo 或错误信息与错误码）
 */
export async function refreshSubscriptionInfo(
  pool: DatabaseQuery,
  row: Pick<ScheduleRow, "id" | "config">,
  { resolveInfo = resolveSubscriptionInfo } = {},
) {
  try {
    const info = await resolveInfo(row.config.input || "");
    // 若本次返回缺失 UP 主名称但 ownerId 与历史一致，沿用旧昵称避免标题退化
    const previous = row.config.sourceInfo;
    if (
      !info.ownerName &&
      info.ownerId &&
      previous &&
      info.ownerId === previous.ownerId
    ) {
      info.ownerName = previous.ownerName || "";
      if (info.kind === "uploader" && info.ownerName)
        info.title = info.ownerName + " 的全部视频";
    }
    await repository.writeSourceInfo(pool, [
      row.id,
      JSON.stringify(info),
      row.config.input,
    ]);
    return { id: row.id, sourceInfo: info };
  } catch (cause) {
    const error = cause as BilibiliFailure;
    // SOURCE_NOT_FOUND 属于确定性失效，直接停用订阅；其他异常视为临时故障仅记录错误提示
    if (error.code === "SOURCE_NOT_FOUND")
      await markSubscriptionUnavailable(pool, row, error);
    else
      await repository.writeSourceInfoError(pool, [
        row.id,
        error.message,
        row.config.input,
      ]);
    return { id: row.id, error: error.message, code: error.code };
  }
}

/**
 * 取出一条待补拉元信息的订阅任务并执行刷新
 * @param pool 支持查询的数据库对象
 * @param options 可选依赖注入（单条元信息刷新函数）
 * @returns 存在待刷新任务并已处理时返回 true，否则返回 false
 */
export async function refreshPendingSubscriptionInfo(
  pool: DatabaseQuery,
  { refreshInfo = refreshSubscriptionInfo } = {},
) {
  const row = (await repository.readInfoPendingTask(pool)).rows[0];
  if (!row) return false;
  await refreshInfo(pool, row);
  return true;
}
