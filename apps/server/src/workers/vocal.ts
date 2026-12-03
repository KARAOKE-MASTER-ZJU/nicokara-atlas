import { mkdir } from "node:fs/promises";
import { createPool } from "@/infra/db/database.js";
import { work } from "@/modules/vocal/config.js";
import * as repository from "@/modules/vocal/repository.js";
import { runVocalQueue } from "@/modules/vocal/runner.js";
import { PythonVocalModel } from "@/modules/vocal/python-model.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";

/**
 * 异步休眠指定毫秒数
 * @param ms 休眠时长（毫秒）
 * @returns 定时结束后兑现的 Promise
 */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 启动独立的人声检测 worker 进程，持续消费数据库中的人声检测任务队列
 * @param _args 命令行参数
 */
export async function main(_args: readonly string[]) {
  const { vocalEntrypoint } = resolveRuntimePaths();
  // 监听进程终止信号，通过 AbortSignal 通知检测循环优雅停机
  const shutdown = new AbortController();
  for (const name of ["SIGTERM", "SIGINT"] as const)
    process.once(name, () => shutdown.abort());
  // 准备音频临时工作目录与数据库任务表
  await mkdir(work, { recursive: true });
  const pool = createPool();
  await repository.ensureVocalSchema(pool);
  // 持续轮询队列；单轮报错时记录日志并在 5 秒后重试
  while (!shutdown.signal.aborted) {
    try {
      await runVocalQueue(pool, {
        signal: shutdown.signal,
        modelFactory: () => new PythonVocalModel(vocalEntrypoint),
      });
    } catch (error) {
      console.error("Vocal worker:", (error as Error).message);
    }
    if (!shutdown.signal.aborted) await sleep(5000);
  }
  await pool.end();
}

// 作为主模块运行时启动人声检测进程
if (import.meta.main) await main(process.argv.slice(2));
