import type { KtvPlatform, PlatformSong, RoomList } from "./model.js";
import { ktvFailure, uuidPattern } from "./model.js";

// karalive 点歌平台地址（ktv-song-web）
const platformUrl = "https://ktv.starfreedomx.top";

/**
 * karalive 点歌平台：`GET /api/songListInfo` 读房间，`POST /api/addSongs` 批量追加。
 * 平台出错时仍返回 HTTP 200，靠 `success: false` 与 `msg`、`index` 区分
 */
export function createKaralive(fetcher: typeof fetch = fetch): KtvPlatform {
  async function request(path: string, options?: RequestInit) {
    let response: Response;
    try {
      response = await fetcher(platformUrl + path, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      // 不知道平台有没有收到；同一批 id 重试不会重复加入
      throw ktvFailure("点歌平台连接超时或中断", 502, "KTV_UNCERTAIN");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw ktvFailure("点歌平台响应不完整", 502, "KTV_UNCERTAIN");
    }
    if (response.status === 404) throw roomGone();
    if (!response.ok)
      throw ktvFailure("点歌平台暂时不可用", 502, "KTV_UNCERTAIN");
    return (body ?? {}) as Record<string, unknown>;
  }
  const roomGone = () =>
    ktvFailure("房间不存在或已失效，请重新连接", 409, "KTV_ROOM_CHANGED");

  return {
    async readRoom(roomId) {
      const data = await request(
        "/api/songListInfo?roomId=" + encodeURIComponent(roomId),
      );
      const list = data.list as RoomList | undefined;
      if (
        !list ||
        !Array.isArray(list.queued) ||
        !Array.isArray(list.sung) ||
        !uuidPattern.test(list.uuid || "")
      ) {
        if (data.msg === "房间不存在") throw roomGone();
        throw ktvFailure(
          (data.msg as string) || "房间数据不完整，请重新连接",
          502,
        );
      }
      return list;
    },

    async addSongs(roomId, songs: readonly PlatformSong[]) {
      const data = await request(
        "/api/addSongs?roomId=" + encodeURIComponent(roomId),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ songs }),
        },
      );
      if (data.success !== true) {
        const message =
          typeof data.msg === "string" && data.msg ? data.msg : "点歌未成功";
        if (message === "房间不存在") throw roomGone();
        if (
          typeof data.index === "number" &&
          Number.isInteger(data.index) &&
          data.index >= 0 &&
          data.index < songs.length
        )
          throw ktvFailure(message, 400, "KTV_SONG_REJECTED", data.index);
        // 平台整批校验后才写入，这里可以确定一首都没加入
        throw ktvFailure("点歌平台拒绝：" + message, 502, "KTV_REJECTED");
      }
      const ids = (value: unknown) =>
        Array.isArray(value)
          ? value.filter((id): id is string => typeof id === "string")
          : [];
      const addedIds = ids(data.addedIds),
        skippedIds = ids(data.skippedIds);
      const answered = new Set([...addedIds, ...skippedIds]);
      if (songs.some((song) => !answered.has(song.id)))
        throw ktvFailure("点歌平台响应不完整", 502, "KTV_UNCERTAIN");
      return { addedIds, skippedIds };
    },
  };
}
