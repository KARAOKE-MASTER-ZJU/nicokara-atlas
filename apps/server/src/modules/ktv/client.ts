import { prepareSong, prepareSongs, requireRoomId } from "./song-input.js";
import { createKaralive } from "./karalive.js";
import { createKtvResourceVerifier } from "./resource-verifier.js";
import { ktvFailure } from "./model.js";
import type { AddInput, KtvFailure, KtvPlatform, RoomList } from "./model.js";

const roomEntries = (list: RoomList) =>
  [...list.queued, ...list.sung, list.singing].filter((entry) => !!entry);

/**
 * 点歌客户端：在点歌平台之上加房间身份核对与（单首点歌的）B 站资源检查
 * @param platform 点歌目标平台，默认 karalive
 * @param verifyResource 单首点歌前的 B 站资源检查
 */
export function createKtvClient({
  platform = createKaralive(),
  verifyResource = createKtvResourceVerifier(),
}: {
  platform?: KtvPlatform;
  verifyResource?: (url: string) => Promise<void>;
} = {}) {
  /** 读房间；给了 expectedUuid 时房间号被平台复用成新房间就报 409 */
  async function readRoom(roomId: unknown, expectedUuid?: unknown) {
    requireRoomId(roomId);
    const list = await platform.readRoom(roomId);
    if (expectedUuid && list.uuid !== expectedUuid)
      throw ktvFailure("房间已更换，请重新连接", 409, "KTV_ROOM_CHANGED");
    return { roomId, uuid: list.uuid, queuedCount: list.queued.length, list };
  }

  async function checkResource(input: AddInput) {
    if (input.skipResourceCheck) return;
    try {
      await verifyResource(input.song.url);
    } catch (error) {
      // 只有调用方明确允许、且只是暂时查不清时放行；确定失效的仍然拦下
      if (
        !input.allowUnverified ||
        (error as KtvFailure).code !== "KTV_RESOURCE_UNVERIFIED"
      )
        throw error;
    }
  }

  /**
   * 点一首歌：已在房间里（同一 id）直接算成功；否则检查 B 站资源后加入。
   * 结果不明时网页用同一个 id 重试即可，不会重复加入
   */
  async function add(value: unknown) {
    const input = prepareSong(value);
    const { roomId, uuid, song } = input;
    const room = await readRoom(roomId, uuid);
    const existing = roomEntries(room.list).find((item) => item.id === song.id);
    if (existing) return { success: true, song: existing, roomId };
    await checkResource(input);
    // 检查资源要几秒，这期间房间号可能被平台复用，提交前再核对一次
    await readRoom(roomId, uuid);
    await platform.addSongs(roomId, [song]);
    return { success: true, song, roomId };
  }

  /**
   * 批量点歌的一批（最多 20 首）：核对房间后原样交给平台，按顺序追加。
   * 不逐首检查 B 站资源（曲库有失效检查，平台也会解析链接）
   */
  async function addMany(value: unknown) {
    const { roomId, uuid, songs } = prepareSongs(value);
    await readRoom(roomId, uuid);
    return { roomId, ...(await platform.addSongs(roomId, songs)) };
  }

  return { readRoom, add, addMany };
}

// KTV 点歌客户端实例类型
export type KtvClient = ReturnType<typeof createKtvClient>;
