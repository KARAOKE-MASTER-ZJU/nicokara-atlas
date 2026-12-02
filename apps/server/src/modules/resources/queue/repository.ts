import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../../infra/db/database.js";
import type { JobStatus } from "../../../infra/jobs/model.js";
import type { ResourceJob } from "./model.js";

export const resourceJobSchema = `CREATE TABLE IF NOT EXISTS resource_search_jobs (
 id text PRIMARY KEY, status text NOT NULL, track_ids jsonb NOT NULL,
 completed integer NOT NULL DEFAULT 0, added integer NOT NULL DEFAULT 0,
 current_title text, failures jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_not_before timestamptz;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_completed integer NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS resource_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS attribution_counts jsonb NOT NULL DEFAULT '{}';
 DROP INDEX IF EXISTS one_active_resource_job;
 CREATE UNIQUE INDEX IF NOT EXISTS one_running_resource_job ON resource_search_jobs ((true)) WHERE status='running';`;

export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742901)");
}

export function readJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE id=$1",
    params,
  );
}

export function readActiveJobs(db: DatabaseQuery) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created_at,id",
  );
}

export function readLastJob(db: DatabaseQuery) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs ORDER BY created_at DESC,id DESC LIMIT 1",
  );
}

export function cancelActiveJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<ResourceJob>(
    paused
      ? "UPDATE resource_search_jobs SET status='paused',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}

export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742902) AS locked",
  );
}

export function readNextJob(db: PoolClient, params: [now: string]) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running') OR (status='paused' AND retry_not_before<=$1) ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END,created_at,id LIMIT 1",
    params,
  );
}

export function resumeDueJob(
  db: PoolClient,
  params: [id: string, now: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' AND retry_not_before<=$2 RETURNING id",
    params,
  );
}

export function markRunning(db: PoolClient, params: [id: string]) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",
    params,
  );
}

export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_search_jobs WHERE id=$1",
    params,
  );
}

export function setRunningTitle(
  db: DatabaseQuery,
  params: [id: string, title: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET current_title=$2,updated_at=now() WHERE id=$1 AND status='running' RETURNING id",
    params,
  );
}

export function lockStatus(db: PoolClient, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_search_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742902)");
}
