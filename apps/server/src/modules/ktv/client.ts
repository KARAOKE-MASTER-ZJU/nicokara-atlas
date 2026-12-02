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

  async function confirmRoomEntry({ roomId, uuid, song }: AddInput) {
    // A timeout can follow a successful POST. Check all three lists by entry ID:
    // another singer can request the same title, and this entry may already be playing.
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

  async function add(value: unknown) {
    const input = prepareSong(value);
    const { roomId, uuid, song } = input;
    const room = await platform.readRoom(roomId, uuid);
    const existing = findRoomEntry(room.list, song.id);
    if (existing) return { success: true, song: existing, roomId };

    await checkResource(input);
    // The room number can be reassigned while Bilibili verifies the video.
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
