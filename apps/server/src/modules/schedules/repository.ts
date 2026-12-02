import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { ScheduleConfig, ScheduleRow } from "./model.js";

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
