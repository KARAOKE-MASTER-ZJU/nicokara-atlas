import type { KtvSongInput } from "../../domain/ktv/requests.ts";
import { roomIdPattern, uuidPattern } from "../../domain/ktv/requests.ts";
import { ApiError, apiRequest, isRecord } from "./http.ts";

export interface KtvProgress {
  readonly status: "queued" | "running" | "awaiting_confirmation" | "completed";
  readonly total: number;
  readonly completed: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly {
    index: number;
    success: boolean;
    code?: string;
  }[];
  readonly resourceError?: { index: number; code?: string };
}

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
    !uuidPattern.test(value.uuid)
  )
    throw new Error("房间数据不完整，请重新连接");
  return { roomId: value.roomId, uuid: value.uuid };
}

export async function submitKtvSong(input: KtvSongInput) {
  const result = await request("/song", input);
  if (!isRecord(result) || result.success !== true)
    throw new Error("点歌未成功，请重试");
  return isRecord(result.song) && typeof result.song.title === "string"
    ? result.song.title
    : input.song.title;
}

function parseProgress(data: unknown): KtvProgress {
  if (
    !isRecord(data) ||
    (data.status !== "queued" &&
      data.status !== "running" &&
      data.status !== "awaiting_confirmation" &&
      data.status !== "completed") ||
    typeof data.total !== "number" ||
    typeof data.completed !== "number" ||
    typeof data.succeeded !== "number" ||
    typeof data.failed !== "number" ||
    !Array.isArray(data.results)
  )
    throw new Error("服务器点歌进度不完整");
  const results = data.results.flatMap((item: unknown) =>
    isRecord(item) &&
    typeof item.index === "number" &&
    typeof item.success === "boolean"
      ? [
          {
            index: item.index,
            success: item.success,
            code: typeof item.code === "string" ? item.code : undefined,
          },
        ]
      : [],
  );
  const error = data.resourceError;
  const resourceError =
    isRecord(error) && typeof error.index === "number"
      ? {
          index: error.index,
          code: typeof error.code === "string" ? error.code : undefined,
        }
      : undefined;
  return {
    status: data.status,
    total: data.total,
    completed: data.completed,
    succeeded: data.succeeded,
    failed: data.failed,
    results,
    resourceError,
  };
}

export const readBatch = async (id: string) =>
  parseProgress(await request("/batches?id=" + encodeURIComponent(id)));
export const submitBatch = async (id: string, items: readonly KtvSongInput[]) =>
  parseProgress(await request("/batches", { id, items }));
export const confirmBatch = async (id: string, skipResourceCheck: boolean) =>
  parseProgress(
    await request("/batches", { id, action: "resume", skipResourceCheck }),
  );
