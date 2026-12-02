import type { Pool } from "pg";
import { taskSubmissionSchema } from "./domains/tasks/repository.js";
import { resourceCheckSchema } from "./domains/resources/check-repository.js";
import { startResourceCheckRunner } from "./domains/resources/check-runner.js";
import {
  resourcePreferenceSchema,
  favoriteCollectionSchema,
} from "./domains/favorites/repository.js";
import { scheduleSchema } from "./domains/schedules/repository.js";
import { seedMetadataSchedules } from "./domains/schedules/service.js";
import { historySchema } from "./domains/library/repository.js";
import { startHistoryRetention } from "./domains/library/history.js";
import { resourceJobSchema } from "./domains/resources/search-repository.js";
import { startResourceJobRunner } from "./domains/resources/search-runner.js";
import { importJobSchema } from "./domains/resources/import-repository.js";
import { auditSchema } from "./domains/accounts/repository.js";
import { initializeSearchRuntime } from "./domains/resources/search-runtime.js";
import { vocalJobSchema } from "./domains/vocal/repository.js";
import { ktvBatchSchema } from "./domains/ktv/repository.js";
import { startKtvBatchRunner } from "./domains/ktv/batch-runner.js";

export async function initializeRuntime(pool: Pool) {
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
  await seedMetadataSchedules(pool);
  await initializeSearchRuntime(pool);
  await pool.query(historySchema);
  startHistoryRetention(pool);
  startResourceJobRunner(pool);
  startResourceCheckRunner(pool);
  startKtvBatchRunner(pool);
}
