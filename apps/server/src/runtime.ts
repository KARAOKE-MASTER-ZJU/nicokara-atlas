import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { resolveRuntimePaths } from "./runtime-paths.js";
import { initializeSearchRuntime } from "./infra/bilibili/runtime.js";
import { startKtvBatchRunner } from "./modules/ktv/batch-runner.js";
import { startBackgroundJobs } from "./modules/subscriptions/service.js";
import { bilibiliReaders } from "./modules/submissions/readers.js";
import { closeInterruptedRuns } from "./modules/status/runs.js";

/**
 * 初始化运行时环境
 * @param pool 数据库连接池
 */
export async function initializeRuntime(pool: Pool) {
  // 全部表结构只在 resources/schema.sql 中维护，语句均可重复执行
  await pool.query(await readFile(resolveRuntimePaths().schema, "utf8"));

  await initializeSearchRuntime(pool);
  await closeInterruptedRuns(pool);

  startKtvBatchRunner(pool);
  // 订阅扫描与失效检查；READ_ONLY 时不跑，避免迁移期间写入
  if (process.env.READ_ONLY !== "true")
    startBackgroundJobs(pool, bilibiliReaders);
}
