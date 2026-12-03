import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { prepareAudio } from "./audio/download.js";
import { work } from "./config.js";
import type { VocalModel } from "./model.js";
import { VocalItemProcessor } from "./process-item.js";
import { PythonVocalModel } from "./python-model.js";
import * as repository from "./repository.js";

/**
 * 从 Linux `/proc/meminfo` 读取当前系统可用内存大小
 * @returns 可用内存容量（MiB）
 */
async function availableMemoryMiB() {
  const text = await readFile("/proc/meminfo", "utf8");
  return Number(/^MemAvailable:\s+(\d+)/m.exec(text)?.[1] || 0) / 1024;
}

// 人声检测队列运行器可注入的运行时选项
interface VocalRunOptions {
  workDirectory?: string;
  prepare?: typeof prepareAudio;
  memory?: typeof availableMemoryMiB;
  modelFactory?: () => VocalModel;
  signal?: AbortSignal;
}

/**
 * 循环处理指定任务的剩余条目，直到全部完成、任务状态变更或收到停机信号
 * @param pool 数据库连接池
 * @param jobId 正在执行的任务 ID
 * @param processor 复用模型的条目处理器
 * @param signal 可选的服务停机取消信号
 */
async function runItems(
  pool: Pool,
  jobId: string,
  processor: VocalItemProcessor,
  signal?: AbortSignal,
) {
  while (!signal?.aborted) {
    const job = (await repository.readJob(pool, [jobId])).rows[0];
    if (job.status !== "running") return;
    if (job.completed >= job.items.length) {
      await repository.completeJobIfDone(pool, [job.id]);
      return;
    }
    if (!(await processor.process(job, signal))) return;
  }
}

/**
 * 尝试抢占全局 worker 锁并消费一条人声检测任务；内存不足时标记等待，充足时从断点逐条执行
 * @param pool 数据库连接池
 * @param options 可选运行配置与测试依赖注入
 */
export async function runVocalQueue(
  pool: Pool,
  {
    workDirectory = work,
    prepare = prepareAudio,
    memory = availableMemoryMiB,
    modelFactory = () => new PythonVocalModel(),
    signal,
  }: VocalRunOptions = {},
) {
  // 通过独立连接持有会话级咨询锁直到本轮结束，耗时的下载与模型推理不占用数据库事务
  const lease = await pool.connect();
  const processor = new VocalItemProcessor(pool, {
    workDirectory,
    prepare,
    modelFactory,
  });
  try {
    if (
      !(await repository.tryRunnerLock(lease)).rows[0].locked ||
      signal?.aborted
    )
      return;
    const job = (await repository.readNextJob(pool)).rows[0];
    if (!job) return;
    // 加载 PANNs 权重需要较高内存，低于 1100 MiB 时暂缓拉起模型并标记 memory-wait
    if ((await memory()) < 1100) {
      await repository.markMemoryWait(pool, [job.id]);
      return;
    }
    await repository.startJob(pool, [job.id]);
    await runItems(pool, job.id, processor, signal);
  } finally {
    processor.close();
    await repository.releaseRunnerLock(lease).catch(() => {});
    lease.release();
  }
}
