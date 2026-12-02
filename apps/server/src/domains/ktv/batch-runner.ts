import type { Pool } from "pg";
import { createKtvClient } from "./client.js";
import type { KtvClient } from "./client.js";
import type { BatchResult, KtvFailure } from "./model.js";
import * as repository from "./repository.js";

export const KTV_BATCH_CONCURRENCY = 1;

// The platform accepts one song per request. Submit in selection order and finish
// retries for each song before starting the next one.
export async function runKtvBatchStep(
  pool: Pool,
  { ktv = createKtvClient() }: { ktv?: Pick<KtvClient, "add"> } = {},
) {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await repository.tryRunnerLock(client)).rows[0]?.locked;
    if (!locked) return;
    const job = (await repository.readNextBatch(client)).rows[0];
    if (!job) return;
    if (job.completed >= job.items.length) {
      await repository.completeBatch(client, [job.id]);
      return;
    }
    const finished = new Set(job.results.map((result) => result.index));
    const indices = job.items
      .map((_, index) => index)
      .filter((index) => !finished.has(index));
    const checkpoint = async (results: BatchResult[]) => {
      if (!results.length) return;
      const succeeded = results.filter((result) => result.success).length;
      await repository.checkpoint(client, [
        job.id,
        results.length,
        succeeded,
        results.length - succeeded,
        JSON.stringify(results),
      ]);
      results.forEach((result) => finished.add(result.index));
    };
    const stopRemaining = () =>
      checkpoint(
        indices
          .filter((index) => !finished.has(index))
          .map((index) => ({
            index,
            success: false,
            songId: job.items[index].song.id,
            message: "房间已更换，停止后续点歌",
            code: "KTV_ROOM_CHANGED",
          })),
      );
    // A restart after the room-change checkpoint must not resume the remaining songs.
    if (job.results.some((result) => result.code === "KTV_ROOM_CHANGED")) {
      await stopRemaining();
      return;
    }
    const selected = indices.slice(0, KTV_BATCH_CONCURRENCY),
      attempts = { ...job.item_attempts };
    for (const index of selected)
      attempts[index] =
        (attempts[index] ?? (index === job.completed ? job.attempts : 0)) + 1;
    await repository.markRunning(client, [job.id, JSON.stringify(attempts)]);
    let roomChanged = false;
    const settled = await Promise.allSettled(
      selected.map(async (index) => {
        const item = job.items[index];
        let result;
        try {
          const added = await ktv.add(item);
          if (!added?.success)
            throw Object.assign(Error("点歌未成功"), { status: 502 });
          result = { index, success: true, songId: item.song.id };
        } catch (cause) {
          const error = cause as KtvFailure;
          if (error.code === "KTV_UNCERTAIN" && attempts[index] < 3) return;
          if (
            ["KTV_RESOURCE_UNVERIFIED", "KTV_RESOURCE_INVALID"].includes(
              error.code!,
            )
          ) {
            await repository.askForConfirmation(client, [
              job.id,
              JSON.stringify({
                index,
                code: error.code,
                message: String(error.message || "资源检查失败").slice(0, 300),
              }),
            ]);
            return;
          }
          if (error.code === "KTV_ROOM_CHANGED") roomChanged = true;
          result = {
            index,
            success: false,
            songId: item.song.id,
            message: String(error.message || "点歌失败").slice(0, 300),
            code: error.code || null,
          };
        }
        await checkpoint([result]);
      }),
    );
    // Do not release the advisory lock while another request/checkpoint is in flight.
    const rejected = settled.find((result) => result.status === "rejected");
    if (rejected) throw rejected.reason;
    if (roomChanged) await stopRemaining();
  } finally {
    try {
      if (locked) await repository.releaseRunnerLock(client);
    } finally {
      client.release();
    }
  }
}
export function startKtvBatchRunner(
  pool: Pool,
  {
    ktv = createKtvClient(),
    intervalMs = 1000,
  }: { ktv?: Pick<KtvClient, "add">; intervalMs?: number } = {},
) {
  let busy = false,
    lastFinished = 0;
  const tick = async () => {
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
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return timer;
}
