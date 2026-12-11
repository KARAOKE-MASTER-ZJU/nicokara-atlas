import type { Pool } from "pg";
import { migrateDatabase } from "./infra/db/migrations.js";
import { initializeSearchRuntime } from "./infra/bilibili/runtime.js";
import { startBackgroundJobs } from "./modules/subscriptions/service.js";
import { bilibiliReaders } from "./modules/submissions/readers.js";
import { closeInterruptedRuns } from "./modules/status/runs.js";

/**
 * 先确认曲库已升级再启动服务。只读实例保留任务状态，留给可写实例接手。
 */
export async function initializeRuntime(pool: Pool, readOnly: boolean) {
  await migrateDatabase(pool, { readOnly });
  await initializeSearchRuntime(pool);
  if (readOnly) return;
  await closeInterruptedRuns(pool);
  startBackgroundJobs(pool, bilibiliReaders);
}
