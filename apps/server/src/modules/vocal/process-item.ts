import type { Pool } from "pg";
import { readLibraryData } from "@/modules/library/repository.js";
import { prepareAudio } from "./audio/download.js";
import { cleanupVocalAudio } from "./audio/cache.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import type { VocalItem, VocalJob, VocalModel, VocalResult } from "./model.js";
import * as repository from "./repository.js";
import { finishVocalItem } from "./results.js";

const maxInterruptedAttempts = 3;

/** 把数据库中的任务状态和进程退出信号合成一个取消信号，供下载与推理共用。返回的 stop 用于结束本条目的轮询。 */
function watchJob(pool: Pool, jobId: string, shutdown?: AbortSignal) {
  const stopped = new AbortController();
  let reading = false;
  const timer = setInterval(async () => {
    if (reading) return;
    reading = true;
    try {
      const status = (await repository.readStatus(pool, [jobId])).rows[0]
        ?.status;
      if (status !== "running") stopped.abort();
    } catch {
      // A worker that cannot verify ownership must stop using this file.
      stopped.abort();
    } finally {
      reading = false;
    }
  }, 2000);
  return {
    signal: shutdown
      ? AbortSignal.any([shutdown, stopped.signal])
      : stopped.signal,
    stop: () => clearInterval(timer),
  };
}

function progressFor(pool: Pool, job: VocalJob) {
  let writing = false;
  return async (seconds: number) => {
    if (writing) return;
    writing = true;
    try {
      await repository.writeProgress(pool, [job.id, seconds, job.completed]);
    } catch {
      /* Progress is advisory; the final result has its own transaction. */
    } finally {
      writing = false;
    }
  };
}

interface ProcessingOptions {
  workDirectory: string;
  prepare: typeof prepareAudio;
  modelFactory: () => VocalModel;
}

/** 一个任务内复用 Python 模型处理多条音频。子进程失败后释放模型，下条需要推理时重新启动。 */
export class VocalItemProcessor {
  private model: VocalModel | null = null;
  private readonly pool: Pool;
  private readonly options: ProcessingOptions;
  constructor(pool: Pool, options: ProcessingOptions) {
    this.pool = pool;
    this.options = options;
  }

  /** 准备音频后调用模型。源信息要求人工核对，或实际解码时长明显短于原片时，返回待确认结果。 */
  private async analyze(
    job: VocalJob,
    item: VocalItem,
    signal: AbortSignal,
  ): Promise<VocalResult> {
    signal.throwIfAborted();
    const audio = await this.options.prepare(
      item,
      signal,
      this.options.workDirectory,
    );
    signal.throwIfAborted();
    if (audio.needsReview) return { mean: null, coverage: 0 };
    await repository.startInference(this.pool, [job.id, audio.duration]);
    this.model ??= this.options.modelFactory();
    const result = await this.model.infer(
      audio.source,
      progressFor(this.pool, job),
      signal,
    );
    // 缺失的尾段可能恰好有歌声，不能用不完整音频判定整首是伴奏。
    if (
      result.durationSeconds &&
      audio.duration &&
      result.durationSeconds < audio.duration * 0.9
    )
      return { ...result, mean: null, coverage: 0 };
    return result;
  }

  /** 处理游标对应的一条资源，记录检测结果并清理本条音频。正常完成返回 true，任务暂停或进程退出时返回 false，调用方停止本轮。 */
  async process(job: VocalJob, shutdown?: AbortSignal) {
    const item = job.items[job.completed];
    const started = Date.now();
    const watch = watchJob(this.pool, job.id, shutdown);
    const elapsed = () => (Date.now() - started) / 1000;
    let charged = false;
    try {
      watch.signal.throwIfAborted();
      const library = await readLibraryData(this.pool);
      const video = library?.videos.find((entry) => entry.id === item.videoId);
      let result: VocalResult;
      let elapsedSeconds: number | undefined;
      if (!vocalEligible(video, item) || video.url !== item.url) {
        result = { mean: null, coverage: 0 };
      } else if (job.current_attempts >= maxInterruptedAttempts) {
        // 进程崩溃会留下已计入的尝试。连续三次中断后记失败并推进游标，避免整队卡在同一首歌。
        result = { error: "检测多次被中断，已跳过；请手动核对" };
        elapsedSeconds = 0;
      } else {
        await repository.startAttempt(this.pool, [job.id, item.title]);
        charged = true;
        result = await this.analyze(job, item, watch.signal);
        watch.signal.throwIfAborted();
      }
      await finishVocalItem(
        this.pool,
        job,
        item,
        result,
        elapsedSeconds ?? elapsed(),
      );
      return true;
    } catch (error) {
      if (watch.signal.aborted) return false;
      if (this.model?.failure) this.close();
      await finishVocalItem(
        this.pool,
        job,
        item,
        { error: String((error as Error).message).slice(-400) },
        elapsed(),
      );
      return true;
    } finally {
      watch.stop();
      // 暂停操作会清零计数。正常停机只退还当前条目已开始的尝试，核对游标以免误退到下一条。
      if (shutdown?.aborted && charged)
        await repository.refundInterruptedAttempt(this.pool, [
          job.id,
          job.completed,
        ]);
      if (canonicalVocalUrl(item.url))
        await cleanupVocalAudio(this.options.workDirectory, item.url);
    }
  }

  close() {
    this.model?.close();
    this.model = null;
  }
}
