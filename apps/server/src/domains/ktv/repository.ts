import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { BatchRow } from "./model.js";

export const ktvBatchSchema = `CREATE TABLE IF NOT EXISTS ktv_batches(
 id uuid PRIMARY KEY,items jsonb NOT NULL,status text NOT NULL DEFAULT 'queued',
 completed integer NOT NULL DEFAULT 0,succeeded integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0,results jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS ktv_batch_queue ON ktv_batches(created_at) WHERE status IN ('queued','running');
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS item_attempts jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS resource_error jsonb;`;

export function readBatch(db: DatabaseQuery, params: [id: string | null]) {
  return db.query<BatchRow>("SELECT * FROM ktv_batches WHERE id=$1", params);
}

export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742917)");
}

export function activeCount(db: PoolClient) {
  return db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM ktv_batches WHERE status IN ('queued','running','awaiting_confirmation')",
  );
}

export function insertBatch(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query<BatchRow>(
    "INSERT INTO ktv_batches(id,items) VALUES($1,$2) RETURNING *",
    params,
  );
}

export function lockBatch(db: PoolClient, params: [id: string]) {
  return db.query<BatchRow>(
    "SELECT * FROM ktv_batches WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function resumeWithoutCheck(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE ktv_batches SET items=$2,resource_error=NULL,status='queued',updated_at=now() WHERE id=$1",
    params,
  );
}

export function skipRejectedSong(
  db: PoolClient,
  params: [id: string, result: string],
) {
  return db.query(
    "UPDATE ktv_batches SET resource_error=NULL,completed=completed+1,failed=failed+1,results=results||$2::jsonb,status=CASE WHEN completed+1>=jsonb_array_length(items) THEN 'completed' ELSE 'queued' END,updated_at=now() WHERE id=$1",
    params,
  );
}

export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742918) AS locked",
  );
}

export function readNextBatch(db: PoolClient) {
  return db.query<BatchRow>(
    "SELECT * FROM ktv_batches WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

export function completeBatch(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE ktv_batches SET status='completed',updated_at=now() WHERE id=$1",
    params,
  );
}

export function checkpoint(
  db: PoolClient,
  params: [
    id: string,
    finished: number,
    succeeded: number,
    failed: number,
    results: string,
  ],
) {
  return db.query(
    "UPDATE ktv_batches SET completed=completed+$2,succeeded=succeeded+$3,failed=failed+$4,attempts=0,results=results||$5::jsonb,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE 'running' END,updated_at=now() WHERE id=$1",
    params,
  );
}

export function markRunning(
  db: PoolClient,
  params: [id: string, attempts: string],
) {
  return db.query(
    "UPDATE ktv_batches SET status='running',attempts=0,item_attempts=$2::jsonb,updated_at=now() WHERE id=$1",
    params,
  );
}

export function askForConfirmation(
  db: PoolClient,
  params: [id: string, error: string],
) {
  return db.query(
    "UPDATE ktv_batches SET status='awaiting_confirmation',resource_error=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742918)");
}
