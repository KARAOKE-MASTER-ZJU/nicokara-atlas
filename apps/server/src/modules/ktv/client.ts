import { prepareSong } from "./song-input.js";
import { createRoomPlatform } from "./platform.js";
import { createKtvResourceVerifier } from "./resource-verifier.js";
import { ktvFailure } from "./model.js";
import type { AddInput, KtvFailure, RoomList } from "./model.js";

/**
 * 在房间的待唱、已唱与正在演唱三份列表中按条目 ID 查找点歌记录
 * @param list 房间歌单快照
 * @param id 点歌条目 UUID
 * @returns 命中的歌曲条目，未找到时返回 undefined
 */
function findRoomEntry(list: RoomList, id: string) {
  return [...list.queued, ...list.sung, list.singing].find(
    (entry) => entry?.id === id,
  );
}

/**
 * 创建具备资源校验、房间身份复核与回执不明二次确认能力的 KTV 点歌客户端
 * @param fetcher HTTP 请求函数，默认使用全局 fetch
 * @param verifyResource 发单前视频资源核验函数
 * @returns 包含 readRoom、add、prepare 的 KTV 客户端对象
 */
export function createKtvClient(
  fetcher = fetch,
  verifyResource = createKtvResourceVerifier(),
) {
  const platform = createRoomPlatform(fetcher);

  /**
   * 按请求配置执行发单前 B 站资源核验
   * @param input 规整后的点歌入参
   */
  async function checkResource(input: AddInput) {
    if (input.skipResourceCheck === true) return;
    try {
      await verifyResource(input.song.url);
    } catch (error) {
      // 仅当调用方明确允许未核验且错误属于暂时无法确认时放行，明确失效错误依然阻断
      if (
        input.allowUnverified !== true ||
        (error as KtvFailure).code !== "KTV_RESOURCE_UNVERIFIED"
      )
        throw error;
    }
  }

  /**
   * 发单回执不明（KTV_UNCERTAIN 或 duplicated）时，回查房间三份歌单确认条目是否已入队
   * @param input 规整后的点歌入参
   * @returns 在房间歌单中找到的歌曲条目；房间变更透传 409，仍未找到则抛出 KTV_UNCERTAIN
   */
  async function confirmRoomEntry({ roomId, uuid, song }: AddInput) {
    // 同名歌曲可能是他人所点，且本条可能已进入在唱或已唱，因此必须跨三份列表精确核对条目 ID
    try {
      const room = await platform.readRoom(roomId, uuid);
      const found = findRoomEntry(room.list, song.id);
      if (found) return found;
    } catch (error) {
      if ((error as KtvFailure).code === "KTV_ROOM_CHANGED") throw error;
    }
    throw ktvFailure(
      "结果尚未确认，请点击重试确认；不会重复加入同一次点歌",
      502,
      "KTV_UNCERTAIN",
    );
  }

  /**
   * 向指定房间点一首歌：先查重幂等返回，核验视频后再复核房间身份，发单结果不明时回查房单确认
   * @param value 客户端提交的原始点歌请求
   * @returns 成功结果，包含确认后的歌曲条目与房间号
   */
  async function add(value: unknown) {
    const input = prepareSong(value);
    const { roomId, uuid, song } = input;
    // 1. 发单前先读房间并按条目 ID 查重，已存在则幂等返回，避免重复点同一首歌
    const room = await platform.readRoom(roomId, uuid);
    const existing = findRoomEntry(room.list, song.id);
    if (existing) return { success: true, song: existing, roomId };

    // 2. 核验 B 站视频可用性
    await checkResource(input);
    // 3. 视频核验耗时期间房间号可能已被平台复用为新房间，发单前再次核对房间 UUID
    await platform.readRoom(roomId, uuid);
    // 4. 向平台提交点歌；仅在明确回执不明（KTV_UNCERTAIN）或 duplicated 时进入房单回查
    try {
      const accepted = await platform.submitSong(input);
      if (accepted) return { success: true, song: accepted, roomId };
    } catch (error) {
      if ((error as KtvFailure).code !== "KTV_UNCERTAIN") throw error;
    }
    return { success: true, song: await confirmRoomEntry(input), roomId };
  }

  return { readRoom: platform.readRoom, add, prepare: prepareSong };
}

// KTV 点歌客户端实例类型
export type KtvClient = ReturnType<typeof createKtvClient>;
