import type { AddInput, PlatformSong, RoomList } from "./model.js";
import { ktvFailure, uuidPattern } from "./model.js";
import { requireRoomId } from "./song-input.js";

const platformUrl = "https://ktv.starfreedomx.top";

interface RoomResponse {
  list?: RoomList;
  msg?: string;
  hash?: string;
}
interface SubmissionResponse {
  success?: boolean;
  duplicated?: boolean;
  song?: PlatformSong;
  msg?: string;
}

export function createRoomPlatform(fetcher: typeof fetch) {
  async function request(
    path: string,
    options?: RequestInit,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetcher(platformUrl + path, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw ktvFailure("点歌平台连接超时或中断", 502, "KTV_UNCERTAIN");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw ktvFailure("点歌平台响应不完整", 502, "KTV_UNCERTAIN");
    }
    if (response.status === 404)
      throw ktvFailure(
        "房间不存在或已失效，请重新连接",
        409,
        "KTV_ROOM_CHANGED",
      );
    if (!response.ok)
      throw ktvFailure("点歌平台暂时不可用", 502, "KTV_UNCERTAIN");
    return body;
  }

  async function readRoom(id: unknown, expectedUuid?: unknown) {
    requireRoomId(id);
    const data = (await request(
      "/api/songListInfo?roomId=" + encodeURIComponent(id),
    )) as RoomResponse;
    const list = data.list;
    if (
      !list ||
      !Array.isArray(list.queued) ||
      !Array.isArray(list.sung) ||
      !uuidPattern.test(list.uuid || "")
    ) {
      throw ktvFailure(data.msg || "房间数据不完整，请重新连接", 502);
    }
    if (expectedUuid && list.uuid !== expectedUuid)
      throw ktvFailure("房间已更换，请重新连接", 409, "KTV_ROOM_CHANGED");
    return {
      roomId: id,
      uuid: list.uuid,
      queuedCount: list.queued.length,
      list,
      hash: data.hash,
    };
  }

  async function submitSong({ roomId, requestId, song }: AddInput) {
    const response = (await request(
      "/api/addSong?roomId=" + encodeURIComponent(roomId),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "request-id": requestId,
        },
        body: JSON.stringify({ song }),
      },
    )) as SubmissionResponse;
    if (response.success && response.song?.id === song.id) return response.song;
    if (!response.duplicated)
      throw ktvFailure(response.msg || "点歌未成功，请重试", 502);
    // A duplicate receipt does not say which queue entry the platform accepted.
    return undefined;
  }

  return { readRoom, submitSong };
}
