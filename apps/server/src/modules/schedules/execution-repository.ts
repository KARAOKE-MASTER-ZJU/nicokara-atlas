import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { ScheduleRow, QueueJob, QueueTable } from "./model.js";

export function readSubmittedTasks(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE last_status='submitted'",
  );
}

export function readQueueStates(
  db: DatabaseQuery,
  table: QueueTable,
  params: [ids: string[]],
) {
  return db.query<QueueJob>(
    `SELECT status${table === "resource_search_jobs" ? ",failures" : ""} FROM ${table} WHERE id=ANY($1::text[])`,
    params,
  );
}

export function writeSubmittedResult(
  db: DatabaseQuery,
  params: [id: string, status: string, result: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1 AND last_status='submitted'",
    params,
  );
}

export function readDueTask(db: DatabaseQuery, skipMetadata: boolean) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE (requested OR (enabled AND next_run_at<=now())) AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted')" +
      (skipMetadata ? " AND kind<>'metadata'" : "") +
      " ORDER BY requested DESC,next_run_at,id LIMIT 1",
  );
}

export function claimTask(
  db: DatabaseQuery,
  params: [id: string, nextAt: string],
) {
  return db.query<ScheduleRow>(
    "UPDATE scheduled_tasks SET requested=false,last_status='running',last_run_at=now(),last_result=NULL,next_run_at=$2,updated_at=now() WHERE id=$1 AND (requested OR (enabled AND next_run_at<=now())) AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING *",
    params,
  );
}

export function writeTaskResult(
  db: DatabaseQuery,
  params: [id: string, status: string, result: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742950) AS locked",
  );
}

export function recoverInterruptedTasks(db: DatabaseQuery) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status='failed',last_result='{\"summary\":\"服务重启中断了本次触发，可立即执行重试。\"}' WHERE last_status='running'",
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742950)");
}
