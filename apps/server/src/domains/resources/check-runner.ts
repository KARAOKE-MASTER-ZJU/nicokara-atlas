import type { Pool, PoolClient } from "pg";
import type { SearchAdmission } from "@atlas/bilibili";
import * as libraryRepository from "../library/task-repository.js";
import * as repository from "./check-repository.js";
import { finishResourceCheckBatch } from "./check-service.js";
import { inspectVideo } from "./inspection.js";
import type { CheckEntry, CheckJob } from "./model.js";
import { resourceCheckEligible } from "./resource-status.js";
import { bilibili } from "./search-runtime.js";

interface CheckWindowOptions {
  inspect?: typeof inspectVideo;
  policy?: SearchAdmission;
  concurrency?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  controlIntervalMs?: number;
  signal?: AbortSignal;
}
const scanSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
export async function runResourceCheckWindow(
  pool: Pool,
  job: CheckJob,
  {
    inspect = inspectVideo,
    policy = bilibili.policy,
    concurrency = 1,
    batchSize = 20,
    flushIntervalMs = 10000,
    controlIntervalMs = 250,
    signal,
  }: CheckWindowOptions = {},
) {
  const controller = new AbortController(),
    abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  concurrency = concurrency === 2 ? 2 : 1;
  batchSize = Math.min(20, Math.max(1, Math.trunc(batchSize) || 20));
  flushIntervalMs = Math.max(1, Number(flushIntervalMs) || 10000);
  const start = job.completed,
    end = Math.min(job.items.length, start + batchSize),
    ready = new Map<number, CheckEntry>();
  const unavailableRows = (await libraryRepository.readUnavailableVideos(pool))
    .rows;
  const unavailableIds = new Set(
    unavailableRows
      .filter((row) => !resourceCheckEligible(row.video))
      .map((row) => row.video.id),
  );
  let next = start,
    cursor = start,
    lastFlush = Date.now(),
    done = false,
    stopped = false;
  const worker = async () => {
    while (next < end && !stopped && !controller.signal.aborted) {
      const index = next++,
        item = job.items[index];
      if (
        item.resources.every((target) => unavailableIds.has(target.videoId))
      ) {
        ready.set(index, {
          index,
          key: item.key,
          result: { skip: true, skipped: item.resources.length },
        });
        continue;
      }
      try {
        const operation = () =>
          inspect(item.key, { signal: controller.signal });
        // The real inspector admits each upstream request itself, including fallback
        // preparation. Wrapping it again in the same policy would deadlock.
        const result =
          inspect === inspectVideo
            ? await inspect(item.key, {
                signal: controller.signal,
                policy,
                concurrency,
              })
            : concurrency > 1 && policy.runConcurrent
              ? await policy.runConcurrent(operation, controller.signal, {
                  maxConcurrency: concurrency,
                })
              : await policy.run(operation, controller.signal);
        if (!controller.signal.aborted)
          ready.set(index, {
            index,
            key: item.key,
            result,
            checkedAt: new Date().toISOString(),
          });
      } catch (error) {
        if (!controller.signal.aborted)
          ready.set(index, {
            index,
            key: item.key,
            result: {
              error: (error as Error).message || "检测失败，请稍后重试",
            },
          });
      }
    }
  };
  const workers = Promise.all(
    Array.from({ length: Math.min(2, Math.max(1, concurrency)) }, worker),
  ).finally(() => {
    done = true;
  });
  try {
    while (!done || ready.size) {
      const state = (await repository.readStatus(pool, [job.id])).rows[0];
      if (!state || !["running", "queued"].includes(state.status)) {
        stopped = true;
        controller.abort();
      }
      const prefix = [];
      for (let index = cursor; ready.has(index); index++)
        prefix.push(ready.get(index)!);
      if (
        prefix.length &&
        (done ||
          stopped ||
          prefix.length >= batchSize ||
          Date.now() - lastFlush >= flushIntervalMs)
      ) {
        const result = await finishResourceCheckBatch(
          pool,
          job,
          prefix,
          (Date.now() - lastFlush) / 1000,
        );
        if (!result.committed) {
          stopped = true;
          controller.abort();
          ready.clear();
        } else {
          for (const entry of prefix) ready.delete(entry.index);
          cursor += result.committed;
          lastFlush = Date.now();
        }
      }
      if (done && !ready.has(cursor)) {
        ready.clear();
        break;
      }
      if (!done) await Promise.race([workers, scanSleep(controlIntervalMs)]);
    }
    await workers;
    return { completed: cursor, stopped };
  } finally {
    controller.abort();
    await workers;
    signal?.removeEventListener("abort", abort);
  }
}
export function startResourceCheckRunner(
  pool: Pool,
  {
    inspect = inspectVideo,
    policy = bilibili.policy,
    tickIntervalMs = 2000,
    concurrency = Number(process.env.RESOURCE_CHECK_CONCURRENCY || 1),
    batchSize = 20,
    flushIntervalMs = 10000,
    controlIntervalMs = 250,
  }: Omit<CheckWindowOptions, "signal"> & { tickIntervalMs?: number } = {},
) {
  let busy = false,
    stopping = false,
    controller: AbortController | undefined;
  const tick = async () => {
    if (busy || stopping) return;
    busy = true;
    let lease: PoolClient | undefined,
      locked = false;
    try {
      lease = await pool.connect();
      locked = (await repository.tryRunnerLock(lease)).rows[0]?.locked;
      if (!locked) return;
      controller = new AbortController();
      while (!stopping) {
        const job = (await repository.readNextCheck(lease)).rows[0];
        if (!job) return;
        const item = job.items[job.completed];
        if (!item) return;
        const claimed = (
          await repository.claimCheck(lease, [job.id, item.title])
        ).rows[0];
        if (!claimed) continue;
        const result = await runResourceCheckWindow(pool, job, {
          inspect,
          policy,
          concurrency,
          batchSize,
          flushIntervalMs,
          controlIntervalMs,
          signal: controller.signal,
        });
        if (result.stopped) return;
      }
    } catch (error) {
      console.error("Resource check:", (error as Error).message);
    } finally {
      try {
        if (locked) await repository.releaseRunnerLock(lease!);
      } catch (error) {
        console.error("Resource check lease:", (error as Error).message);
      } finally {
        lease?.release();
        busy = false;
      }
    }
  };
  const timer = setInterval(
    () => void tick(),
    tickIntervalMs,
  ) as NodeJS.Timeout & { stop(): void };
  timer.unref();
  timer.stop = () => {
    stopping = true;
    clearInterval(timer);
    controller?.abort();
  };
  void tick();
  return timer;
}
