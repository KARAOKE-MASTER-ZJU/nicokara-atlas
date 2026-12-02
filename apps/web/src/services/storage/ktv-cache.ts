import type { CatalogPick } from "../../domain/catalog/selection.ts";
import type { KtvRoom, KtvSongInput } from "../../domain/ktv/requests.ts";
import { roomIdPattern, uuidPattern } from "../../domain/ktv/requests.ts";
import { isRecord } from "../api/http.ts";
import { readPreference, writePreference } from "./preferences.ts";

export interface SavedChoice {
  readonly videoId: string;
  readonly picks: readonly CatalogPick[];
}
export interface SavedBatch {
  readonly id: string;
  readonly accepted: boolean;
  readonly items: readonly KtvSongInput[];
  readonly choices: readonly SavedChoice[];
  readonly decision?: boolean;
}

const keys = {
  room: "nicokara-ktv-room",
  pending: "nicokara-ktv-pending",
  batch: "nicokara-ktv-batch",
  retry: "nicokara-ktv-retry",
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
    typeof value.requestId === "string" &&
    typeof value.song.id === "string" &&
    typeof value.song.title === "string" &&
    typeof value.song.url === "string" &&
    typeof value.song.addedBy === "string"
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

export function restoreKtvBatch(
  kind: "batch" | "retry" = "batch",
): SavedBatch | null {
  const saved = read(keys[kind]);
  if (
    !isRecord(saved) ||
    typeof saved.id !== "string" ||
    !uuidPattern.test(saved.id) ||
    !Array.isArray(saved.items) ||
    !saved.items.length ||
    saved.items.length > 1000 ||
    !saved.items.every(isSong) ||
    !Array.isArray(saved.choices) ||
    saved.items.length !== saved.choices.length
  )
    return null;
  const choices = saved.choices.map(readChoice);
  if (choices.some((choice) => !choice)) return null;
  return {
    id: saved.id,
    items: saved.items,
    choices: choices.filter((choice) => choice !== undefined),
    accepted: saved.accepted === true,
    decision: typeof saved.decision === "boolean" ? saved.decision : undefined,
  };
}

export const persistKtvRoom = (room: KtvRoom | null) =>
  writePreference(keys.room, JSON.stringify(room));
export const persistKtvPending = (pending: ReadonlyMap<string, KtvSongInput>) =>
  writePreference(keys.pending, JSON.stringify([...pending].slice(-1000)));
export const persistKtvBatch = (
  batch: SavedBatch | null,
  kind: "batch" | "retry" = "batch",
) => writePreference(keys[kind], JSON.stringify(batch));
