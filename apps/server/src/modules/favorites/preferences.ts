import type { DatabaseQuery } from "@/infra/db/database.js";
import {
  deleteResourcePreference,
  readResourcePreferences,
  writeResourcePreference,
} from "./repository.js";

export async function listResourcePreferences(
  db: DatabaseQuery,
  userId: string,
) {
  const rows = await readResourcePreferences(db, userId);
  return Object.fromEntries(rows.map((row) => [row.track_id, row.video_id]));
}

/** 为用户指定某首歌优先使用的视频。传 null 可清除偏好，视频已删除或已移到别的歌时返回 409。 */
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
  else if (!(await writeResourcePreference(db, userId, trackId, videoId)))
    throw Object.assign(new Error("资源已删除或已移到其他歌曲，请刷新后重试"), {
      status: 409,
    });
  return { trackId, videoId };
}
