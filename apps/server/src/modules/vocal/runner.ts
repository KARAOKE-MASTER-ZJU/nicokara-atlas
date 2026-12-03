import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { prepareAudio } from "./audio/download.js";
import { work } from "./config.js";
import type { VocalModel } from "./model.js";
import { VocalItemProcessor } from "./process-item.js";
import { PythonVocalModel } from "./python-model.js";
import * as repository from "./repository.js";

async function availableMemoryMiB() {
  const text = await readFile("/proc/meminfo", "utf8");
  return Number(/^MemAvailable:\s+(\d+)/m.exec(text)?.[1] || 0) / 1024;
}

interface VocalRunOptions {
  workDirectory?: string;
  prepare?: typeof prepareAudio;
  memory?: typeof availableMemoryMiB;
  modelFactory?: () => VocalModel;
  signal?: AbortSignal;
}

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

/** 尝试领取一个人声检测任务。可用内存不足时标记等待，条件满足时从已保存的进度逐条处理。 */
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
  // 独占锁持有到下载和检测结束，耗时的模型推理放在数据库事务之外。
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
