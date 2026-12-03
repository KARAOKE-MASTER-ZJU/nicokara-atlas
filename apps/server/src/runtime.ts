import type { Pool } from "pg";
import { taskSubmissionSchema } from "./infra/jobs/submission.js";
import { resourceCheckSchema } from "./modules/resources/checks/repository.js";
import { startResourceCheckRunner } from "./modules/resources/checks/runner.js";
import {
  resourcePreferenceSchema,
  favoriteCollectionSchema,
} from "./modules/favorites/repository.js";
import { scheduleSchema } from "./modules/schedules/repository.js";
import { seedMetadataSchedules } from "./modules/schedules/seed.js";
import { historySchema } from "./modules/library/history.js";
import { startHistoryRetention } from "./modules/library/history.js";
import { resourceJobSchema } from "./modules/resources/queue/repository.js";
import { startResourceJobRunner } from "./modules/resources/queue/runner.js";
import { importJobSchema } from "./modules/resources/imports/repository.js";
import { auditSchema } from "./modules/accounts/repository.js";
import { initializeSearchRuntime } from "./infra/bilibili/runtime.js";
import { vocalJobSchema } from "./modules/vocal/repository.js";
import { ktvBatchSchema } from "./modules/ktv/repository.js";
import { startKtvBatchRunner } from "./modules/ktv/batch-runner.js";

/**
 * 初始化运行时环境
 * @param pool 数据库连接池
 */
export async function initializeRuntime(pool: Pool) {
  // 执行数据库模式文件，创建必要的表和索引
  await pool.query(taskSubmissionSchema);
  await pool.query(resourceJobSchema);
  await pool.query(importJobSchema);
  await pool.query(auditSchema);
  await pool.query(vocalJobSchema);
  await pool.query(ktvBatchSchema);
  await pool.query(resourceCheckSchema);
  await pool.query(resourcePreferenceSchema);
  await pool.query(favoriteCollectionSchema);
  await pool.query(scheduleSchema);
  await pool.query(historySchema);

  // 种子数据初始化，包括元数据调度任务和搜索运行时环境
  await seedMetadataSchedules(pool);
  await initializeSearchRuntime(pool);

  // 在 API 进程内启动后台任务（定时调度与人声检测由独立 worker 进程负责）
  startHistoryRetention(pool);
  startResourceJobRunner(pool);
  startResourceCheckRunner(pool);
  startKtvBatchRunner(pool);
}
