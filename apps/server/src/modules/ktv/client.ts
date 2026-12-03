import { prepareSong } from "./song-input.js";
import { createRoomPlatform } from "./platform.js";
import { createKtvResourceVerifier } from "./resource-verifier.js";
import { ktvFailure } from "./model.js";
import type { AddInput, KtvFailure, RoomList } from "./model.js";

function findRoomEntry(list: RoomList, id: string) {
  return [...list.queued, ...list.sung, list.singing].find(
    (entry) => entry?.id === id,
  );
}

export function createKtvClient(
  fetcher = fetch,
  verifyResource = createKtvResourceVerifier(),
) {
  const platform = createRoomPlatform(fetcher);

  async function checkResource(input: AddInput) {
    if (input.skipResourceCheck === true) return;
    try {
      await verifyResource(input.song.url);
    } catch (error) {
      if (
        input.allowUnverified !== true ||
        (error as KtvFailure).code !== "KTV_RESOURCE_UNVERIFIED"
      )
        throw error;
    }
  }

  /** 发单结果不明时，按点歌条目 ID 查询待唱、在唱和已唱列表。仍找不到就返回待确认状态。 */
  async function confirmRoomEntry({ roomId, uuid, song }: AddInput) {
    // 同名歌可能是别人点的，自己的条目也可能已经开唱，所以查三份列表并核对 ID。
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

  /** 向指定房间点一首歌。已有同一条目就返回原结果，核验视频后再次核对房间身份，再向平台发单。 */
  async function add(value: unknown) {
    const input = prepareSong(value);
    const { roomId, uuid, song } = input;
    const room = await platform.readRoom(roomId, uuid);
    const existing = findRoomEntry(room.list, song.id);
    if (existing) return { success: true, song: existing, roomId };

    await checkResource(input);
    // 验证视频期间，平台可能已把同一房间号分配给另一个房间。
    await platform.readRoom(roomId, uuid);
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
export type KtvClient = ReturnType<typeof createKtvClient>;
