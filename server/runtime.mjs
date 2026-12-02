import {taskSubmissionSchema} from './tasks/task-submission.mjs';
import {resourceCheckSchema,startResourceCheckRunner} from './resources/resource-check.mjs';
import {resourcePreferenceSchema} from './accounts/resource-preferences.mjs';
import {favoriteCollectionSchema} from './accounts/favorite-collections.mjs';
import {scheduleSchema,seedMetadataSchedules} from './schedules/schedules.mjs';
import {historySchema,startHistoryRetention} from './library/history.mjs';
import {resourceJobSchema,startResourceJobRunner} from './resources/resource-jobs.mjs';
import {importJobSchema} from './resources/import-jobs.mjs';
import {auditSchema} from './accounts/audit.mjs';
import {fetchBilibili,initializeSearchRuntime} from './resources/search-runtime.mjs';
import {vocalJobSchema} from './vocal/vocal-jobs.mjs';
import {ktvBatchSchema,startKtvBatchRunner} from './ktv/ktv-batches.mjs';

export {fetchBilibili};

// The remaining JS domains are initialized in their existing order.
export async function initializeRuntime(pool){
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
