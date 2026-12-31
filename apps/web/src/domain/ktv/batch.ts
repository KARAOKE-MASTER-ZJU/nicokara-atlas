import type { KtvSong } from "./requests.ts";

// 每次提交给点歌平台的最多歌曲数（karalive 的上限）
export const SONGS_PER_REQUEST = 20;
// 一次选择最多点的歌曲数
export const MAX_BATCH_SONGS = 1000;
// 结果不明（网络中断、平台暂时不可用）时同一批最多试几次，再不行就暂停等用户继续
const ATTEMPTS = 3;

/** 批量点歌的进度，存在浏览器里；中断后按同一批歌曲 id 续点 */
export interface BatchState {
  readonly id: string;
  readonly roomId: string;
  readonly uuid: string;
  readonly songs: readonly KtvSong[];
  // 还没提交的歌（songs 的下标，按选择顺序）
  readonly remaining: readonly number[];
  readonly succeeded: number;
  readonly failed: readonly { index: number; message: string }[];
}

export type BatchOutcome =
  | { kind: "done"; state: BatchState }
  | { kind: "paused"; state: BatchState; message: string }
  | { kind: "room-changed"; state: BatchState; message: string }
  | { kind: "room-idle"; state: BatchState; message: string }
  | { kind: "stopped"; state: BatchState; message?: string };

/** 提交失败的样子（与 ApiError 一致） */
interface SendFailure {
  readonly message: string;
  readonly status?: number;
  readonly code?: string;
  readonly index?: number;
}

export function newBatch(
  id: string,
  roomId: string,
  uuid: string,
  songs: readonly KtvSong[],
): BatchState {
  return {
    id,
    roomId,
    uuid,
    songs,
    remaining: songs.map((_, index) => index),
    succeeded: 0,
    failed: [],
  };
}

const uncertain = (error: SendFailure) =>
  error.code === "KTV_UNCERTAIN" ||
  !error.status ||
  error.status >= 500 ||
  error.status === 429;

/**
 * 按 20 首一批顺序提交：
 * - 平台指出某一首不合法时，那一首记为失败，同一批其余的重新提交；
 * - 结果不明时用同一批 id 重试（已加入的会被平台跳过），连续 3 次不行就暂停；
 * - 房间更换时停下，剩下的不再提交；
 * - 房间太久没有动静时停下，由调用方请用户确认房间后再接着提交
 * @param send 提交一批，返回平台确认加入或已存在的歌曲 id
 * @param progress 每批有结果后回调（保存进度、更新界面）；succeededIndexes 为这一批成功的下标
 * @param shouldStop 用户断开或换了房间时返回 true
 */
export async function sendBatch(
  initial: BatchState,
  send: (songs: readonly KtvSong[]) => Promise<readonly string[]>,
  {
    progress = () => {},
    shouldStop = () => false,
    sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    progress?: (state: BatchState, succeededIndexes: readonly number[]) => void;
    shouldStop?: () => boolean;
    sleep?: (ms: number) => Promise<unknown>;
  } = {},
): Promise<BatchOutcome> {
  let state = initial;
  let tries = 0;
  while (state.remaining.length) {
    if (shouldStop()) return { kind: "stopped", state };
    const chunk = state.remaining.slice(0, SONGS_PER_REQUEST);
    try {
      const accepted = new Set(await send(chunk.map((i) => state.songs[i]!)));
      tries = 0;
      const ok = chunk.filter((i) => accepted.has(state.songs[i]!.id));
      const missing = chunk.filter((i) => !accepted.has(state.songs[i]!.id));
      state = {
        ...state,
        remaining: state.remaining.slice(chunk.length),
        succeeded: state.succeeded + ok.length,
        failed: [
          ...state.failed,
          ...missing.map((index) => ({ index, message: "点歌平台没有确认" })),
        ],
      };
      progress(state, ok);
    } catch (cause) {
      const error = cause as SendFailure;
      if (
        typeof error.index === "number" &&
        error.status === 400 &&
        chunk[error.index] !== undefined
      ) {
        // 整批都没加入：去掉不合法的那一首，其余的下一轮重新提交
        const bad = chunk[error.index]!;
        state = {
          ...state,
          remaining: state.remaining.filter((i) => i !== bad),
          failed: [...state.failed, { index: bad, message: error.message }],
        };
        progress(state, []);
        continue;
      }
      if (error.code === "KTV_ROOM_CHANGED")
        return { kind: "room-changed", state, message: error.message };
      if (error.code === "KTV_ROOM_IDLE")
        return { kind: "room-idle", state, message: error.message };
      if (uncertain(error)) {
        if (++tries < ATTEMPTS) {
          await sleep(2000 * tries);
          continue;
        }
        return { kind: "paused", state, message: error.message };
      }
      return { kind: "stopped", state, message: error.message };
    }
  }
  return { kind: "done", state };
}
