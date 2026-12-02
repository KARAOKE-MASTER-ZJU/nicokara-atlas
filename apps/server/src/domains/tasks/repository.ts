import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../db/database.js";
interface Receipt {
  kind: string;
  fingerprint: string;
  job_id: string;
}

export const taskSubmissionSchema = `
CREATE TABLE IF NOT EXISTS task_submissions (
 actor_kind text NOT NULL,
 actor_id text NOT NULL,
 request_id text NOT NULL,
 kind text NOT NULL,
 fingerprint text NOT NULL,
 job_id text NOT NULL,
 PRIMARY KEY (actor_kind, actor_id, request_id)
);`;

export function lockReceipt(db: PoolClient, params: [identity: string]) {
  return db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    params,
  );
}

export function readReceipt(
  db: PoolClient,
  params: [kind: string, actorId: string, requestId: string],
) {
  return db.query<Receipt>(
    "SELECT kind, fingerprint, job_id FROM task_submissions WHERE actor_kind=$1 AND actor_id=$2 AND request_id=$3",
    params,
  );
}

export function insertReceipt(
  db: PoolClient,
  params: [
    actorKind: string,
    actorId: string,
    requestId: string,
    kind: string,
    fingerprint: string,
    jobId: string | number,
  ],
) {
  return db.query(
    "INSERT INTO task_submissions (actor_kind, actor_id, request_id, kind, fingerprint, job_id) VALUES ($1,$2,$3,$4,$5,$6)",
    params,
  );
}

export const taskTables = {
  resource: "resource_search_jobs",
  check: "resource_check_jobs",
  vocal: "vocal_jobs",
} as const;
export type TaskKind = keyof typeof taskTables;
type TaskTable = (typeof taskTables)[TaskKind];

export function deleteFinished(
  db: DatabaseQuery,
  kind: TaskKind,
  table: TaskTable,
  ids: string[],
) {
  return db.query<{ id: string }>(
    `DELETE FROM ${table} WHERE id=ANY($1::text[]) AND status IN ('completed','cancelled'${kind === "resource" ? ",'failed'" : ""}) RETURNING id`,
    [ids],
  );
}
export function readProtected(
  db: DatabaseQuery,
  table: TaskTable,
  ids: string[],
) {
  return db.query<{ id: string }>(
    `SELECT id FROM ${table} WHERE id=ANY($1::text[]) AND status IN ('queued','running','paused')`,
    [ids],
  );
}
