import type { Pool, PoolClient } from "pg";
import { createKtvClient } from "./client.js";
import type { KtvClient } from "./client.js";
import type { BatchRow, BatchResult, KtvFailure } from "./model.js";
import * as repository from "./repository.js";

type SongSender = Pick<KtvClient, "add">;

async function checkpoint(
  client: PoolClient,
  batchId: string,
  results: BatchResult[],
) {
  if (!results.length) return;
  const succeeded = results.filter((result) => result.success).length;
  await repository.checkpoint(client, [
    batchId,
    results.length,
    succeeded,
    results.length - succeeded,
    JSON.stringify(results),
  ]);
}

async function stopAfterRoomChange(
  client: PoolClient,
  job: BatchRow,
  remaining: number[],
) {
  await checkpoint(
    client,
    job.id,
    remaining.map((index) => ({
      index,
      success: false,
      songId: job.items[index].song.id,
      message: "房间已更换，停止后续点歌",
      code: "KTV_ROOM_CHANGED",
    })),
  );
}

async function sendBatchEntry(
  client: PoolClient,
  ktv: SongSender,
  job: BatchRow,
  index: number,
) {
  const item = job.items[index];
  // Older batches stored the unfinished entry's attempts on the batch itself.
  const previous =
    job.item_attempts[index] ?? (index === job.completed ? job.attempts : 0);
  const attempt = previous + 1;
  await repository.markRunning(client, [
    job.id,
    JSON.stringify({ ...job.item_attempts, [index]: attempt }),
  ]);

  let result: BatchResult;
  try {
    const added = await ktv.add(item);
    if (!added?.success)
      throw Object.assign(Error("点歌未成功"), { status: 502 });
    result = { index, success: true, songId: item.song.id };
  } catch (cause) {
    const error = cause as KtvFailure;
    if (error.code === "KTV_UNCERTAIN" && attempt < 3) return;
    if (
      error.code === "KTV_RESOURCE_UNVERIFIED" ||
      error.code === "KTV_RESOURCE_INVALID"
    ) {
      const confirmation = {
        index,
        code: error.code,
        message: String(error.message || "资源检查失败").slice(0, 300),
      };
      await repository.askForConfirmation(client, [
        job.id,
        JSON.stringify(confirmation),
      ]);
      return;
    }
    result = {
      index,
      success: false,
      songId: item.song.id,
      message: String(error.message || "点歌失败").slice(0, 300),
      code: error.code || null,
    };
  }
  await checkpoint(client, job.id, [result]);
  return result;
}

async function advanceNextBatch(client: PoolClient, ktv: SongSender) {
  const job = (await repository.readNextBatch(client)).rows[0];
  if (!job) return;
  if (job.completed >= job.items.length) {
    await repository.completeBatch(client, [job.id]);
    return;
  }
  const finished = new Set(job.results.map((result) => result.index));
  const remaining = job.items
    .map((_, index) => index)
    .filter((index) => !finished.has(index));
  // The process can stop after recording a room change but before marking the tail.
  if (job.results.some((result) => result.code === "KTV_ROOM_CHANGED")) {
    await stopAfterRoomChange(client, job, remaining);
    return;
  }
  // Submit in playlist order. Hold the session lock through the upstream call
  // and its checkpoint so a second worker cannot overtake an unfinished song.
  const [next, ...later] = remaining;
  if (next === undefined) return;
  const result = await sendBatchEntry(client, ktv, job, next);
  if (result?.code === "KTV_ROOM_CHANGED")
    await stopAfterRoomChange(client, job, later);
}

export async function runKtvBatchStep(
  pool: Pool,
  { ktv = createKtvClient() }: { ktv?: SongSender } = {},
) {
  const client = await pool.connect();
  try {
    if (!(await repository.tryRunnerLock(client)).rows[0]?.locked) return;
    try {
      await advanceNextBatch(client, ktv);
    } finally {
      await repository.releaseRunnerLock(client);
    }
  } finally {
    client.release();
  }
}

export function startKtvBatchRunner(
  pool: Pool,
  {
    ktv = createKtvClient(),
    intervalMs = 1000,
  }: { ktv?: SongSender; intervalMs?: number } = {},
) {
  let busy = false;
  let lastFinished = 0;
  async function tick() {
    if (busy || Date.now() - lastFinished < intervalMs) return;
    busy = true;
    try {
      await runKtvBatchStep(pool, { ktv });
    } catch (error) {
      console.error("KTV batch:", (error as Error).message);
    } finally {
      lastFinished = Date.now();
      busy = false;
    }
  }
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return timer;
}
