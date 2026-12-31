import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { KtvRoom, KtvSong, KtvSongInput } from "@/domain/ktv/requests.ts";
import { MAX_BATCH_SONGS } from "@/domain/ktv/batch.ts";
import type { BatchState } from "@/domain/ktv/batch.ts";
import { roomIdPattern, uuidPattern } from "@/domain/ktv/requests.ts";
import { isRecord } from "@/services/api/http.ts";
import { readPreference, writePreference } from "./preferences.ts";

export interface SavedChoice {
  readonly videoId: string;
  readonly picks: readonly CatalogPick[];
}
/** 浏览器里保存的批量点歌进度：网页关闭或中断后，连回同一房间可以接着点 */
export interface SavedBatch extends BatchState {
  // 与 songs 一一对应：每首来自哪个资源、点完后要取消选中的条目
  readonly choices: readonly SavedChoice[];
}

const keys = {
  room: "nicokara-ktv-room",
  name: "nicokara-ktv-name",
  pending: "nicokara-ktv-pending",
  batch: "nicokara-ktv-batches",
} as const;

function read(key: string): unknown {
  try {
    return JSON.parse(readPreference(key) ?? "null");
  } catch {
    return null;
  }
}

function isSong(value: unknown): value is KtvSongInput {
  if (!isRecord(value) || !isRecord(value.song)) return false;
  return (
    typeof value.roomId === "string" &&
    typeof value.uuid === "string" &&
    isKtvSong(value.song)
  );
}

function isKtvSong(value: unknown): value is KtvSong {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.url === "string" &&
    typeof value.addedBy === "string"
  );
}

function readChoice(input: unknown): SavedChoice | undefined {
  if (!isRecord(input) || typeof input.videoId !== "string") return;
  const picks = Array.isArray(input.picks)
    ? input.picks.flatMap((pick: unknown): CatalogPick[] =>
        isRecord(pick) &&
        (pick.kind === "track" || pick.kind === "video") &&
        typeof pick.id === "string"
          ? [{ kind: pick.kind, id: pick.id }]
          : [],
      )
    : (["track", "video"] as const).flatMap((kind) => {
        const ids = input[kind + "Ids"];
        return Array.isArray(ids)
          ? ids
              .filter((id): id is string => typeof id === "string")
              .map((id) => ({ kind, id }))
          : [];
      });
  return { videoId: input.videoId, picks };
}

export function restoreKtvRoom(): KtvRoom | null {
  const data = read(keys.room);
  if (
    !isRecord(data) ||
    typeof data.roomId !== "string" ||
    !roomIdPattern.test(data.roomId) ||
    typeof data.uuid !== "string" ||
    !uuidPattern.test(data.uuid) ||
    typeof data.username !== "string"
  )
    return null;
  return {
    roomId: data.roomId,
    uuid: data.uuid,
    username: data.username,
    connectionId:
      typeof data.connectionId === "string"
        ? data.connectionId
        : crypto.randomUUID(),
    confirmedAt:
      typeof data.confirmedAt === "number" ? data.confirmedAt : undefined,
    skipResourceCheck: data.skipResourceCheck === true,
    resourceCheckPrompted: data.resourceCheckPrompted === true,
  };
}

export function restoreKtvPending(): Map<string, KtvSongInput> {
  const data = read(keys.pending);
  return new Map(
    Array.isArray(data)
      ? data
          .slice(-1000)
          .flatMap((entry: unknown): [string, KtvSongInput][] =>
            Array.isArray(entry) &&
            typeof entry[0] === "string" &&
            isSong(entry[1])
              ? [[entry[0], entry[1]]]
              : [],
          )
      : [],
  );
}

export function restoreKtvBatch(): SavedBatch | null {
  const saved = read(keys.batch);
  if (
    !isRecord(saved) ||
    typeof saved.id !== "string" ||
    typeof saved.roomId !== "string" ||
    !roomIdPattern.test(saved.roomId) ||
    typeof saved.uuid !== "string" ||
    !uuidPattern.test(saved.uuid) ||
    !Array.isArray(saved.songs) ||
    !saved.songs.length ||
    saved.songs.length > MAX_BATCH_SONGS ||
    !saved.songs.every(isKtvSong) ||
    !Array.isArray(saved.choices) ||
    saved.choices.length !== saved.songs.length ||
    !Array.isArray(saved.remaining) ||
    typeof saved.succeeded !== "number" ||
    !Array.isArray(saved.failed)
  )
    return null;
  const songs = saved.songs;
  const choices = saved.choices.map(readChoice);
  if (choices.some((choice) => !choice)) return null;
  const remaining = saved.remaining.filter(
    (i): i is number => Number.isInteger(i) && i >= 0 && i < songs.length,
  );
  if (!remaining.length) return null;
  return {
    id: saved.id,
    roomId: saved.roomId,
    uuid: saved.uuid,
    songs,
    choices: choices.filter((choice) => choice !== undefined),
    remaining,
    succeeded: saved.succeeded,
    failed: saved.failed.flatMap((item: unknown) =>
      isRecord(item) &&
      typeof item.index === "number" &&
      typeof item.message === "string"
        ? [{ index: item.index, message: item.message }]
        : [],
    ),
  };
}

/** 上次连接用的点歌用户名；断开后仍保留，下次连接时填上 */
export const restoreKtvName = () => readPreference(keys.name) ?? "";
export const persistKtvName = (name: string) =>
  writePreference(keys.name, name);

export const persistKtvRoom = (room: KtvRoom | null) =>
  writePreference(keys.room, JSON.stringify(room));
export const persistKtvPending = (pending: ReadonlyMap<string, KtvSongInput>) =>
  writePreference(keys.pending, JSON.stringify([...pending].slice(-1000)));
export const persistKtvBatch = (batch: SavedBatch | null) =>
  writePreference(keys.batch, JSON.stringify(batch));
