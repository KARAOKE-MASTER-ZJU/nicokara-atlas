import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { VocalJob } from "./model.js";

export const vocalJobSchema = `CREATE TABLE IF NOT EXISTS vocal_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,labeled integer NOT NULL DEFAULT 0,review_count integer NOT NULL DEFAULT 0,
 failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,elapsed_seconds double precision NOT NULL DEFAULT 0,
 current_title text,current_phase text,current_seconds double precision NOT NULL DEFAULT 0,current_duration double precision,
 results jsonb NOT NULL DEFAULT '[]',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE vocal_jobs ADD COLUMN IF NOT EXISTS current_attempts integer NOT NULL DEFAULT 0;
 CREATE INDEX IF NOT EXISTS vocal_job_queue ON vocal_jobs(created_at) WHERE status IN ('queued','running','paused');`;

export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742911)");
}

export function activeForMerge(db: PoolClient) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE",
  );
}

export function replaceItems(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE vocal_jobs SET items=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

export function insertJob(
  db: PoolClient,
  params: [id: string, items: string, actor: string],
) {
  return db.query<VocalJob>(
    "INSERT INTO vocal_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *",
    params,
  );
}

export function readJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<VocalJob>("SELECT * FROM vocal_jobs WHERE id=$1", params);
}

export function listJobs(db: DatabaseQuery) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12",
  );
}

export function cancelActiveJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<VocalJob>(
    "UPDATE vocal_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

export function lockJob(db: PoolClient, params: [id: string]) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function finishItem(
  db: PoolClient,
  params: [
    id: string,
    labeled: number,
    review: number,
    failed: number,
    skipped: number,
    seconds: number,
    results: string,
  ],
) {
  return db.query(
    "UPDATE vocal_jobs SET completed=completed+1,labeled=labeled+$2,review_count=review_count+$3,failed=failed+$4,skipped=skipped+$5,elapsed_seconds=elapsed_seconds+$6,results=results||$7::jsonb,current_attempts=0,current_title=NULL,current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1",
    params,
  );
}

export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<VocalJob>(
    paused
      ? "UPDATE vocal_jobs SET status='paused',current_attempts=0,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE vocal_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}

export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742912) AS locked",
  );
}

export function readNextJob(db: DatabaseQuery) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

export function markMemoryWait(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET current_phase='memory-wait',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",
    params,
  );
}

export function startJob(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",
    params,
  );
}

export function completeJobIfDone(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET status='completed',current_title=NULL,current_phase=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(items)",
    params,
  );
}

export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: VocalJob["status"] }>(
    "SELECT status FROM vocal_jobs WHERE id=$1",
    params,
  );
}

export function startAttempt(
  db: DatabaseQuery,
  params: [id: string, title: string],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_attempts=current_attempts+1,current_title=$2,current_phase='download',current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function startInference(
  db: DatabaseQuery,
  params: [id: string, duration: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_phase='inference',current_duration=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function writeProgress(
  db: DatabaseQuery,
  params: [id: string, seconds: number, completed: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_seconds=$2,updated_at=now() WHERE id=$1 AND status='running' AND completed=$3",
    params,
  );
}

export function refundInterruptedAttempt(
  db: DatabaseQuery,
  params: [id: string, completed: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_attempts=GREATEST(current_attempts-1,0),current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND completed=$2 AND status='running'",
    params,
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742912)");
}

export function ensureVocalSchema(db: DatabaseQuery) {
  return db.query(vocalJobSchema);
}
