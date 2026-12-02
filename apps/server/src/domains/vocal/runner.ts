import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { work } from "./config.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import { finishVocalItem } from "./service.js";
import { prepareAudio } from "./download.js";
import { cleanupVocalAudio } from "./files.js";
import { Model } from "./python-model.js";
import type { VocalModel, VocalResult } from "./model.js";
import * as repository from "./repository.js";
import * as libraryRepository from "../library/task-repository.js";

async function memoryAvailable() {
  const text = await readFile("/proc/meminfo", "utf8");
  return Number(/^MemAvailable:\s+(\d+)/m.exec(text)?.[1] || 0) / 1024;
}

interface VocalRunOptions {
  workDirectory?: string;
  prepare?: typeof prepareAudio;
  memory?: typeof memoryAvailable;
  finish?: typeof finishVocalItem;
  modelFactory?: () => VocalModel;
  signal?: AbortSignal;
}

export async function runVocalQueue(
  pool: Pool,
  {
    workDirectory = work,
    prepare = prepareAudio,
    memory = memoryAvailable,
    finish = finishVocalItem,
    modelFactory = () => new Model(),
    signal,
  }: VocalRunOptions = {},
) {
  const lease = await pool.connect();
  let model: VocalModel | null = null;
  try {
    if (!(await repository.tryRunnerLock(lease)).rows[0].locked) return;
    if (signal?.aborted) return;
    let job = (await repository.readNextJob(pool)).rows[0];
    if (!job) return;
    if ((await memory()) < 1100) {
      await repository.markMemoryWait(pool, [job.id]);
      return;
    }
    await repository.startJob(pool, [job.id]);
    while (true) {
      if (signal?.aborted) return;
      job = (await repository.readJob(pool, [job.id])).rows[0];
      if (job.status !== "running") return;
      if (job.completed >= job.items.length) {
        await repository.completeJobIfDone(pool, [job.id]);
        return;
      }
      const itemIndex = job.completed,
        item = job.items[itemIndex],
        started = Date.now(),
        controller = new AbortController();
      let checking = false,
        attemptStarted = false;
      const shutdown = () => controller.abort();
      signal?.addEventListener("abort", shutdown, { once: true });
      if (signal?.aborted) shutdown();
      const cancellation = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          const row = (await repository.readStatus(pool, [job.id])).rows[0];
          if (row?.status !== "running") controller.abort();
        } catch {
          controller.abort();
        } finally {
          checking = false;
        }
      }, 2000);
      try {
        controller.signal.throwIfAborted();
        const library = (await libraryRepository.readTaskLibrary(pool)).rows[0]
          ?.data;
        const video = library?.videos.find((v) => v.id === item.videoId);
        if (!vocalEligible(video, item) || video.url !== item.url) {
          await finish(
            pool,
            job,
            item,
            { mean: null, coverage: 0 },
            (Date.now() - started) / 1000,
          );
          continue;
        }
        if (job.current_attempts >= 3) {
          await finish(
            pool,
            job,
            item,
            { error: "检测多次被中断，已跳过；请手动核对" },
            0,
          );
          continue;
        }
        await repository.startAttempt(pool, [job.id, item.title]);
        attemptStarted = true;
        controller.signal.throwIfAborted();
        const audio = await prepare(item, controller.signal);
        controller.signal.throwIfAborted();
        let result: VocalResult;
        if (audio.needsReview) result = { mean: null, coverage: 0 };
        else {
          await repository.startInference(pool, [job.id, audio.duration]);
          model ??= modelFactory();
          let updating = false;
          result = await model.infer(
            audio.source,
            (seconds) => {
              if (updating) return;
              updating = true;
              repository
                .writeProgress(pool, [job.id, seconds, job.completed])
                .catch(() => {})
                .finally(() => (updating = false));
            },
            controller.signal,
          );
        }
        if (
          result.durationSeconds &&
          audio.duration &&
          result.durationSeconds < audio.duration * 0.9
        )
          result = { ...result, mean: null, coverage: 0 };
        controller.signal.throwIfAborted();
        await finish(pool, job, item, result, (Date.now() - started) / 1000);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (model?.failure) {
          model.close();
          model = null;
        }
        await finish(
          pool,
          job,
          item,
          { error: String((error as Error).message).slice(-400) },
          (Date.now() - started) / 1000,
        );
      } finally {
        clearInterval(cancellation);
        signal?.removeEventListener("abort", shutdown);
        // Graceful service restarts do not consume the crash retry budget. The
        // cursor guard prevents refunding an attempt belonging to the next item.
        if (signal?.aborted && attemptStarted)
          await repository.refundInterruptedAttempt(pool, [
            job.id,
            job.completed,
          ]);
        if (canonicalVocalUrl(item.url))
          await cleanupVocalAudio(workDirectory, item.url);
      }
    }
  } finally {
    model?.close();
    await repository.releaseRunnerLock(lease).catch(() => {});
    lease.release();
  }
}
