import type { Pool, PoolClient } from "pg";
import type { SearchAdmission } from "@atlas/bilibili";
import { readIneligibleVideoIds } from "./selection.js";
import { bilibili } from "../../../infra/bilibili/runtime.js";
import type { CheckEntry, CheckItem, CheckJob, Inspection } from "./model.js";
import { inspectVideo } from "./lookup.js";
import { finishResourceCheckBatch } from "./results.js";
import * as checkRepository from "./repository.js";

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
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const workers = concurrency === 2 ? 2 : 1;
  const size = Math.min(20, Math.max(1, Math.trunc(batchSize) || 20));
  const flushMs = Math.max(1, Number(flushIntervalMs) || 10000);
  const ineligible = await readIneligibleVideoIds(pool);
  const end = Math.min(job.items.length, job.completed + size);
  const ready = new Map<number, CheckEntry>();
  let next = job.completed;
  let cursor = job.completed;
  let lastFlush = Date.now();
  let done = false;
  let stopped = false;
  async function inspectNext() {
    while (next < end && !controller.signal.aborted) {
      const index = next++;
      const entry = await inspectEntry(
        index,
        job.items[index],
        ineligible,
        inspect,
        policy,
        workers,
        controller.signal,
      );
      if (!controller.signal.aborted) ready.set(index, entry);
    }
  }
  const work = Promise.all(
    Array.from({ length: workers }, inspectNext),
  ).finally(() => {
    done = true;
  });
  try {
    while (!done || ready.size) {
      const state = (await checkRepository.readStatus(pool, [job.id])).rows[0];
      if (!state || !["running", "queued"].includes(state.status)) {
        stopped = true;
        controller.abort();
      }
      // A later video can finish first. Only a contiguous prefix can advance the durable cursor.
      const prefix = readyPrefix(ready, cursor);
      if (
        prefix.length &&
        (done ||
          stopped ||
          prefix.length >= size ||
          Date.now() - lastFlush >= flushMs)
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
      if (done && !ready.has(cursor)) break;
      if (!done) await Promise.race([work, scanSleep(controlIntervalMs)]);
    }
    return { completed: cursor, stopped };
  } finally {
    controller.abort();
    await work;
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
  let busy = false;
  let stopping = false;
  let controller: AbortController | undefined;
  const tick = async () => {
    if (busy || stopping) return;
    busy = true;
    let lease: PoolClient | undefined;
    let locked = false;
    try {
      lease = await pool.connect();
      locked = (await checkRepository.tryRunnerLock(lease)).rows[0]?.locked;
      if (!locked) return;
      controller = new AbortController();
      while (!stopping) {
        const job = (await checkRepository.readNextCheck(lease)).rows[0];
        if (!job) return;
        const item = job.items[job.completed];
        if (!item) return;
        const claimed = (
          await checkRepository.claimCheck(lease, [job.id, item.title])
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
        if (locked) await checkRepository.releaseRunnerLock(lease!);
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

async function inspectEntry(
  index: number,
  item: CheckItem,
  ineligible: Set<string>,
  inspect: typeof inspectVideo,
  policy: SearchAdmission,
  concurrency: number,
  signal: AbortSignal,
): Promise<CheckEntry> {
  const key = item.key;
  if (item.resources.every((target) => ineligible.has(target.videoId)))
    return {
      index,
      key,
      result: { skip: true, skipped: item.resources.length },
    };
  try {
    // The live reader asks for admission for each upstream request, including fallback.
    // Giving that reader a second slot here would wait on the slot it already holds.
    let result: Inspection;
    if (inspect === inspectVideo)
      result = await inspect(key, { signal, policy, concurrency });
    else {
      const operation = () => inspect(key, { signal });
      result =
        concurrency > 1 && policy.runConcurrent
          ? await policy.runConcurrent(operation, signal, {
              maxConcurrency: concurrency,
            })
          : await policy.run(operation, signal);
    }
    return { index, key, result, checkedAt: new Date().toISOString() };
  } catch (error) {
    return {
      index,
      key,
      result: { error: (error as Error).message || "检测失败，请稍后重试" },
    };
  }
}

function readyPrefix(ready: Map<number, CheckEntry>, cursor: number) {
  const prefix: CheckEntry[] = [];
  for (let index = cursor; ; index++) {
    const entry = ready.get(index);
    if (!entry) return prefix;
    prefix.push(entry);
  }
}
