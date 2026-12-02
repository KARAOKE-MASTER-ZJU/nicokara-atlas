import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type {
  ScheduleConfig,
  ScheduleRow,
  QueueJob,
  QueueTable,
} from "./model.js";

export const scheduleSchema = `CREATE TABLE IF NOT EXISTS scheduled_tasks (
 id text PRIMARY KEY,name text NOT NULL,kind text NOT NULL,config jsonb NOT NULL,
 enabled boolean NOT NULL DEFAULT true,actor jsonb,next_run_at timestamptz NOT NULL,
 requested boolean NOT NULL DEFAULT false,last_run_at timestamptz,last_status text,
 last_result jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(next_run_at) WHERE enabled;
 CREATE TABLE IF NOT EXISTS schedule_settings (key text PRIMARY KEY);
 ALTER TABLE schedule_settings ADD COLUMN IF NOT EXISTS value jsonb;`;

export function listTasks(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks ORDER BY created_at,id",
  );
}

export function readTiming(db: DatabaseQuery) {
  return db.query<{ value: ScheduleConfig }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-frequency'",
  );
}

export function lockEdits(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742951)");
}

export function lockTask(db: PoolClient, params: [id: string]) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function updateTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    kind: string,
    config: string,
    actor: string,
    nextAt: string,
  ],
) {
  return db.query<ScheduleRow>(
    "UPDATE scheduled_tasks SET name=$2,kind=$3,config=$4,actor=$5,next_run_at=$6,updated_at=now() WHERE id=$1 RETURNING *",
    params,
  );
}

export function countTasks(db: PoolClient) {
  return db.query<{ count: string }>(
    "SELECT count(*) AS count FROM scheduled_tasks",
  );
}

export function readSubscriptionsEnabled(db: PoolClient) {
  return db.query<{ value: boolean }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-enabled'",
  );
}

export function insertTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    kind: string,
    config: string,
    actor: string,
    nextAt: string,
    enabled: boolean,
  ],
) {
  return db.query<ScheduleRow>(
    "INSERT INTO scheduled_tasks(id,name,kind,config,actor,next_run_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
    params,
  );
}

export function requestAllSubscriptions(
  db: PoolClient,
  params: [actor: string],
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET requested=true,actor=$1,updated_at=now() WHERE kind='subscription' AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING id",
    params,
  );
}

export function setAllSubscriptions(
  db: PoolClient,
  enabled: boolean,
  params: [enabled: boolean, nextAt: string, actor: string],
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET enabled=$1,requested=false,next_run_at=$2,actor=$3,updated_at=now() WHERE kind='subscription'" +
      (enabled ? " AND NOT (config ? 'sourceUnavailable')" : "") +
      " RETURNING id",
    params,
  );
}

export function writeSubscriptionsEnabled(
  db: PoolClient,
  params: [enabled: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-enabled',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

export function deleteTask(db: PoolClient, params: [id: string]) {
  return db.query("DELETE FROM scheduled_tasks WHERE id=$1", params);
}

export function requestTask(
  db: PoolClient,
  params: [id: string, actor: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET requested=true,actor=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

export function setTaskEnabled(
  db: PoolClient,
  params: [id: string, enabled: boolean, nextAt: string, actor: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET enabled=$2,requested=false,next_run_at=$3,actor=$4,updated_at=now() WHERE id=$1",
    params,
  );
}

export function renameDefaultBandori(db: PoolClient) {
  return db.query(
    "UPDATE scheduled_tasks SET name='BanG Dream! 歌曲数据库同步',updated_at=now() WHERE kind='metadata' AND config->>'source'='bandori' AND name='BanG Dream! 数据库更新'",
  );
}

export function seedMetadataTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    config: string,
    nextAt: string,
    source: string,
  ],
) {
  return db.query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at) SELECT $1,$2,'metadata',$3,$4 WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='metadata' AND config->>'source'=$5) ON CONFLICT DO NOTHING",
    params,
  );
}

export function seedDefaultScan(
  db: PoolClient,
  params: [config: string, nextAt: string],
) {
  return db.query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at,enabled) SELECT 'default-scan','资源有效性扫描','scan',$1,$2,false WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='scan') ON CONFLICT DO NOTHING",
    params,
  );
}

export function readLegacyTimingMarker(db: PoolClient) {
  return db.query<{ key: string }>(
    "SELECT key FROM schedule_settings WHERE key='unified-0500-v1'",
  );
}

export function lockTimingRows(db: PoolClient) {
  return db.query<{ id: string; config: ScheduleConfig }>(
    "SELECT id,config FROM scheduled_tasks FOR UPDATE",
  );
}

export function migrateTaskTime(
  db: PoolClient,
  params: [id: string, config: string, nextAt: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=$2,next_run_at=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

export function markTimingMigrated(db: PoolClient) {
  return db.query(
    "INSERT INTO schedule_settings(key) VALUES('unified-0500-v1') ON CONFLICT DO NOTHING",
  );
}

export function writeSubscriptionTiming(
  db: PoolClient,
  params: [config: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-frequency',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

export function syncSubscriptionTiming(
  db: PoolClient,
  params: [config: string, nextAt: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=config||$1::jsonb,next_run_at=$2,updated_at=now() WHERE kind='subscription' AND (config->>'cadence' IS DISTINCT FROM $1::jsonb->>'cadence' OR config->>'time' IS DISTINCT FROM $1::jsonb->>'time' OR config->>'weekday' IS DISTINCT FROM $1::jsonb->>'weekday')",
    params,
  );
}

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

export function disableMissingSubscription(
  db: DatabaseQuery,
  params: [
    id: string,
    message: string | undefined,
    failure: string,
    input: string,
  ],
) {
  return db.query(
    "UPDATE scheduled_tasks SET enabled=false,requested=false,config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text,'sourceUnavailable',$3::jsonb),updated_at=now() WHERE id=$1 AND kind='subscription' AND config->>'input'=$4",
    params,
  );
}

export function writeSourceInfo(
  db: DatabaseQuery,
  params: [id: string, sourceInfo: string, input: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoError'-'sourceUnavailable'-'sourceInfoPending')||jsonb_build_object('sourceInfo',$2::jsonb),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

export function writeSourceInfoError(
  db: DatabaseQuery,
  params: [id: string, message: string | undefined, input: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

export function readInfoPendingTask(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE kind='subscription' AND config->>'sourceInfoPending'='true' ORDER BY updated_at,id LIMIT 1",
  );
}

export function ensureScheduleSchema(db: DatabaseQuery) {
  return db.query(scheduleSchema);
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
