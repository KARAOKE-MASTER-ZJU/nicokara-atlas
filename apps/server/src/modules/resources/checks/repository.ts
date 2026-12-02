import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../../infra/db/database.js";
import type { JobStatus } from "../../../infra/jobs/model.js";
import type { CheckJob } from "./model.js";

export const resourceCheckSchema = `CREATE TABLE IF NOT EXISTS resource_check_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,checked integer NOT NULL DEFAULT 0,
 unavailable integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,
 current_title text,last_error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS resource_check_queue ON resource_check_jobs(created_at) WHERE status IN ('queued','running','paused');
 ALTER TABLE resource_check_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;`;

export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742914)");
}

export function activeForMerge(db: PoolClient) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE",
  );
}

export function replaceItems(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE resource_check_jobs SET items=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

export function insertCheck(
  db: PoolClient,
  params: [id: string, items: string, actor: string],
) {
  return db.query<CheckJob>(
    "INSERT INTO resource_check_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *",
    params,
  );
}

export function readCheck(db: PoolClient, params: [id: string]) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE id=$1",
    params,
  );
}

export function listChecks(db: DatabaseQuery) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12",
  );
}

export function cancelCheck(db: DatabaseQuery, params: [id: string]) {
  return db.query<CheckJob>(
    "UPDATE resource_check_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

export function lockCheck(db: PoolClient, params: [id: string]) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function completeWindow(
  db: PoolClient,
  params: [
    id: string,
    groups: number,
    checked: number,
    unavailable: number,
    failed: number,
    skipped: number,
    lastError: string | null,
    seconds: number,
  ],
) {
  return db.query(
    "UPDATE resource_check_jobs SET completed=completed+$2,checked=checked+$3,unavailable=unavailable+$4,failed=failed+$5,skipped=skipped+$6,last_error=$7,elapsed_seconds=elapsed_seconds+$8,current_title=NULL,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE status END,updated_at=now() WHERE id=$1",
    params,
  );
}

export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_check_jobs WHERE id=$1",
    params,
  );
}

export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742915) AS locked",
  );
}

export function readNextCheck(db: PoolClient) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

export function claimCheck(
  db: PoolClient,
  params: [id: string, title: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_check_jobs SET status='running',current_title=$2,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",
    params,
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742915)");
}

export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<CheckJob>(
    paused
      ? "UPDATE resource_check_jobs SET status='paused',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE resource_check_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}
