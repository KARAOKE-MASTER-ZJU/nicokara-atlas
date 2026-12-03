import type { DatabaseQuery } from "@/infra/db/database.js";
import {
  deleteResourcePreference,
  readResourcePreferences,
  writeResourcePreference,
} from "./repository.js";

/**
 * 查询用户的曲目优先视频偏好映射
 * @param db 数据库查询对象
 * @param userId 用户 ID
 * @returns 以 trackId 为键、videoId 为值的映射对象
 */
export async function listResourcePreferences(
  db: DatabaseQuery,
  userId: string,
) {
  const rows = await readResourcePreferences(db, userId);
  return Object.fromEntries(rows.map((row) => [row.track_id, row.video_id]));
}

/**
 * 设置或清除用户对指定曲目的优先视频偏好
 * @param db 数据库查询对象
 * @param userId 用户 ID
 * @param input 包含 trackId 与 videoId（传 null 表示清除）的原始请求体
 * @returns 已保存的 trackId 与 videoId
 */
export async function setResourcePreference(
  db: DatabaseQuery,
  userId: string,
  input: unknown,
) {
  const { trackId, videoId } = (input || {}) as {
    trackId?: unknown;
    videoId?: unknown;
  };
  const validId = (id: unknown): id is string =>
    typeof id === "string" && id.length > 0 && id.length <= 256;
  if (!validId(trackId) || (videoId !== null && !validId(videoId)))
    throw Object.assign(new Error("请选择歌曲和资源"), { status: 400 });
  if (videoId === null) await deleteResourcePreference(db, userId, trackId);
  // 写入失败说明该视频已不存在或已不再属于目标曲目，返回 409 提示刷新
  else if (!(await writeResourcePreference(db, userId, trackId, videoId)))
    throw Object.assign(new Error("资源已删除或已移到其他歌曲，请刷新后重试"), {
      status: 409,
    });
  return { trackId, videoId };
}
