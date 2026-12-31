import type { KtvSong, KtvSongInput } from "@/domain/ktv/requests.ts";
import { roomIdPattern, uuidPattern } from "@/domain/ktv/requests.ts";
import { ApiError, apiRequest, isRecord } from "./http.ts";

async function request(path: string, body?: unknown) {
  try {
    return await apiRequest("/ktv" + path, { body, timeout: 60000 });
  } catch (error) {
    if (error instanceof ApiError && error.code === "INVALID_RESPONSE") {
      throw new ApiError(
        "点歌结果尚未确认，请点击重试",
        error.status,
        "KTV_UNCERTAIN",
      );
    }
    if (
      error instanceof Error &&
      ["TimeoutError", "AbortError", "TypeError"].includes(error.name)
    ) {
      throw new ApiError(
        "网络中断，点歌结果尚未确认，请点击重试",
        0,
        "KTV_UNCERTAIN",
      );
    }
    throw error;
  }
}

export async function connectKtv(roomId: string) {
  const value = await request("/room?roomId=" + encodeURIComponent(roomId));
  if (
    !isRecord(value) ||
    typeof value.roomId !== "string" ||
    !roomIdPattern.test(value.roomId) ||
    typeof value.uuid !== "string" ||
    !uuidPattern.test(value.uuid) ||
    typeof value.confirmedAt !== "number"
  )
    throw new Error("房间数据不完整，请重新连接");
  return {
    roomId: value.roomId,
    uuid: value.uuid,
    confirmedAt: value.confirmedAt,
  };
}

export async function submitKtvSong(input: KtvSongInput) {
  const result = await request("/song", input);
  if (!isRecord(result) || result.success !== true)
    throw new Error("点歌未成功，请重试");
  return isRecord(result.song) && typeof result.song.title === "string"
    ? result.song.title
    : input.song.title;
}

/**
 * 批量点歌的一批（最多 20 首）
 * @returns 平台确认加入或已在房间里的歌曲 id
 */
export async function submitKtvSongs(
  roomId: string,
  uuid: string,
  songs: readonly KtvSong[],
  confirmedAt?: number,
) {
  const result = await request("/songs", { roomId, uuid, songs, confirmedAt });
  const ids = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
  if (!isRecord(result))
    throw new ApiError("点歌结果尚未确认，请重试", 502, "KTV_UNCERTAIN");
  return [...ids(result.addedIds), ...ids(result.skippedIds)];
}
