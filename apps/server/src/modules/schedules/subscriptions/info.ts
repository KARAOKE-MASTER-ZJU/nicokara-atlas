import type { BilibiliClient, BilibiliFailure } from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow } from "@/modules/schedules/model.js";
import * as repository from "./repository.js";
import { detectImportSource } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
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
  // Queue admission and rate-limit cooldowns can legitimately exceed 20s.
  // fetchUpstream bounds each actual network request to 15s instead.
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
/** 刷新订阅来源的名称和归属信息。确认来源已消失时停用订阅，临时查询错误只记入状态。 */
export async function refreshSubscriptionInfo(
  pool: DatabaseQuery,
  row: Pick<ScheduleRow, "id" | "config">,
  { resolveInfo = resolveSubscriptionInfo } = {},
) {
  try {
    const info = await resolveInfo(row.config.input || "");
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
export async function refreshPendingSubscriptionInfo(
  pool: DatabaseQuery,
  { refreshInfo = refreshSubscriptionInfo } = {},
) {
  const row = (await repository.readInfoPendingTask(pool)).rows[0];
  if (!row) return false;
  await refreshInfo(pool, row);
  return true;
}
