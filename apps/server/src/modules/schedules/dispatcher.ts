import type { Pool } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import * as repository from "./execution-repository.js";
import { nextScheduleTime } from "./configuration.js";
import {
  executeClaim,
  refreshSubmittedSchedules,
} from "./execution-results.js";
import { runScheduledTask } from "./run-task.js";
import { refreshPendingSubscriptionInfo } from "./subscriptions/info.js";

async function claimDueTask(pool: DatabaseQuery, skipMetadata: boolean) {
  const {
    rows: [due],
  } = await repository.readDueTask(pool, skipMetadata);
  if (!due) return;
  // The worker owns the session lock, but an API user can still pause or edit the task.
  // The conditional UPDATE rechecks eligibility before handing work to the runner.
  const {
    rows: [claimed],
  } = await repository.claimTask(pool, [due.id, nextScheduleTime(due.config)]);
  return claimed;
}

export function createScheduleDispatcher(
  pool: Pool,
  {
    runTask = runScheduledTask,
    refreshPendingInfo = refreshPendingSubscriptionInfo,
  } = {},
) {
  let metadataWork: Promise<void> | null = null;
  let infoWork: Promise<boolean | void> | null = null;
  let failure: unknown;

  function rememberFailure(error: unknown) {
    failure = error;
  }

  // A source import can run for hours. Keep at most one metadata child and one
  // pending-info lookup in flight while other due tasks continue to be claimed.
  function refreshPendingInfoInBackground() {
    if (infoWork) return;
    infoWork = refreshPendingInfo(pool)
      .catch(rememberFailure)
      .finally(() => {
        infoWork = null;
      });
  }

  return {
    async tick() {
      if (failure) throw failure;
      refreshPendingInfoInBackground();
      const skipMetadata = metadataWork !== null;
      await refreshSubmittedSchedules(pool);
      const task = await claimDueTask(pool, skipMetadata);
      if (!task) return false;
      const execution = executeClaim(pool, task, runTask);
      if (task.kind === "metadata") {
        metadataWork = execution.catch(rememberFailure).finally(() => {
          metadataWork = null;
        });
      } else {
        await execution;
      }
      return true;
    },
    async drain() {
      await Promise.all([metadataWork, infoWork]);
      if (failure) throw failure;
    },
  };
}
