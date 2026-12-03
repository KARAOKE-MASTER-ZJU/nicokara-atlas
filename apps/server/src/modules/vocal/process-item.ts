import type { Pool } from "pg";
import { readLibraryData } from "@/modules/library/repository.js";
import { prepareAudio } from "./audio/download.js";
import { cleanupVocalAudio } from "./audio/cache.js";
import { canonicalVocalUrl, vocalEligible } from "./classification.js";
import type { VocalItem, VocalJob, VocalModel, VocalResult } from "./model.js";
import * as repository from "./repository.js";
import { finishVocalItem } from "./results.js";

// 单条视频连续异常中断（如 SIGKILL / OOM / 进程崩溃）的最大重试次数，超过后标记失败跳过
const maxInterruptedAttempts = 3;

/**
 * 定时轮询数据库任务状态并与进程停机信号合并，生成供下载与推理共用的取消信号
 * @param pool 数据库连接池
 * @param jobId 当前执行的任务 ID
 * @param shutdown 可选的服务停机信号（如 SIGTERM）
 * @returns 合并后的 `signal` 与清理轮询定时器的 `stop()` 方法
 */
function watchJob(pool: Pool, jobId: string, shutdown?: AbortSignal) {
  const stopped = new AbortController();
  let reading = false;
  const timer = setInterval(async () => {
    if (reading) return;
    reading = true;
    try {
      const status = (await repository.readStatus(pool, [jobId])).rows[0]
        ?.status;
      // 任务被暂停、取消或不再处于 running 时立即中止当前条目的下载/推理
      if (status !== "running") stopped.abort();
    } catch {
      // 无法核实任务归属权（如数据库连接中断）时主动中止，避免继续占用音频文件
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

/**
 * 生成带并发防重入的推理进度上报回调，将已处理秒数写入数据库
 * @param pool 数据库连接池
 * @param job 当前任务快照（用于核对 completed 游标）
 * @returns 接收已处理秒数的进度回调函数
 */
function progressFor(pool: Pool, job: VocalJob) {
  let writing = false;
  return async (seconds: number) => {
    if (writing) return;
    writing = true;
    try {
      await repository.writeProgress(pool, [job.id, seconds, job.completed]);
    } catch {
      // 进度仅用于前端展示，单次写入失败可忽略，最终结果会在独立事务中提交
    } finally {
      writing = false;
    }
  };
}

// 条目处理器的外部依赖与目录配置
interface ProcessingOptions {
  workDirectory: string;
  prepare: typeof prepareAudio;
  modelFactory: () => VocalModel;
}

// 单个任务周期内复用同一个 Python 模型子进程处理多条音频；子进程故障后自动释放并在下条重建
export class VocalItemProcessor {
  private model: VocalModel | null = null;
  private readonly pool: Pool;
  private readonly options: ProcessingOptions;
  constructor(pool: Pool, options: ProcessingOptions) {
    this.pool = pool;
    this.options = options;
  }

  /**
   * 准备单条音频并调用人声模型推理；若源信息提示需人工核对或解码时长不足原片 90%，返回待确认结果
   * @param job 当前人声检测任务
   * @param item 待分析的视频条目
   * @param signal 取消信号
   * @returns 模型推理结果（需人工核对时 `mean` 为 null）
   */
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
    // 缺失的尾段可能恰好含有人声，解码时长不足原片 90% 时不能直接判为纯伴奏
    if (
      result.durationSeconds &&
      audio.duration &&
      result.durationSeconds < audio.duration * 0.9
    )
      return { ...result, mean: null, coverage: 0 };
    return result;
  }

  /**
   * 处理当前游标对应的单条视频，提交标注结果并清理临时音频缓存
   * @param job 当前人声检测任务
   * @param shutdown 可选的服务停机信号（SIGTERM 等优雅退出场景）
   * @returns 本条已推进（含成功/跳过/记失败）返回 true；被暂停、取消或停机中断时返回 false
   */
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
        // SIGKILL / OOM / 崩溃不会退还 current_attempts；连续 3 次异常中断后记失败并推进游标，防止队列死循环
        result = { error: "检测多次被中断，已跳过；请手动核对" };
        elapsedSeconds = 0;
      } else {
        // 正式开始前先递增尝试计数，确保后续若遭强杀能留下中断痕迹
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
      // 任务被暂停、取消或收到停机信号时不记失败，交由调用方退出循环
      if (watch.signal.aborted) return false;
      // 若 Python 模型进程本身已故障，释放实例以便下一条重新拉起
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
      // 中断计数规则：手动暂停会直接清零；优雅停机（SIGTERM）退还本次尝试计数（校验游标防误退）；强杀（SIGKILL）则保留计数
      if (shutdown?.aborted && charged)
        await repository.refundInterruptedAttempt(this.pool, [
          job.id,
          job.completed,
        ]);
      if (canonicalVocalUrl(item.url))
        await cleanupVocalAudio(this.options.workDirectory, item.url);
    }
  }

  /**
   * 关闭当前复用的模型子进程并清空引用
   */
  close() {
    this.model?.close();
    this.model = null;
  }
}
