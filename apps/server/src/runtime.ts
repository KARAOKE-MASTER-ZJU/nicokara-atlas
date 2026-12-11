import type { Pool } from "pg";
import type { FastifyBaseLogger } from "fastify";
import { createInitialAdmin } from "./modules/accounts/service.js";
import { migrateDatabase } from "./infra/db/migrations.js";
import { initializeSearchRuntime } from "./infra/bilibili/runtime.js";
import { startBackgroundJobs } from "./modules/subscriptions/service.js";
import { bilibiliReaders } from "./modules/submissions/readers.js";
import { closeInterruptedRuns } from "./modules/status/runs.js";

/**
 * 启动前核对迁移。可写实例创建初始管理员并启动后台任务，返回停止任务的函数。
 */
export async function initializeRuntime(
  pool: Pool,
  readOnly: boolean,
  log: Pick<FastifyBaseLogger, "info">,
) {
  await migrateDatabase(pool, { readOnly });
  await initializeSearchRuntime(pool);
  if (readOnly) return;
  const admin = await createInitialAdmin(pool);
  if (admin) log.info(admin, "初始管理员已创建");
  await closeInterruptedRuns(pool);
  return startBackgroundJobs(pool, bilibiliReaders);
}
