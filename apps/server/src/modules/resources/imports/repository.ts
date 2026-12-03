import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { BilibiliPart, BilibiliVideo } from "@atlas/bilibili";
import type { ImportJob } from "@/modules/resources/queue/model.js";

import type { ReviewStatus } from "./attribution.js";

export interface ImportReview {
  status: ReviewStatus;
  job_id: string;
  payload: { item: BilibiliVideo; part: BilibiliPart };
}

export interface ReviewListEntry {
  id: string;
  payload: ImportReview["payload"];
  created_at: Date;
}

export const incrementalImportSchema = `CREATE TABLE IF NOT EXISTS resource_import_seen (
 source_key text NOT NULL,bvid text NOT NULL,fingerprint text NOT NULL,
 processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(source_key,bvid));
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS skipped integer NOT NULL DEFAULT 0;`;

export const importJobSchema =
  incrementalImportSchema +
  `
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS job_type text NOT NULL DEFAULT 'search';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS source jsonb;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS cursor jsonb NOT NULL DEFAULT '{}';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS total integer;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS pending integer NOT NULL DEFAULT 0;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS filtered integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS resource_import_reviews (
 id text PRIMARY KEY, job_id text, status text NOT NULL DEFAULT 'pending',
 payload jsonb NOT NULL, track_id text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS pending_resource_import_reviews ON resource_import_reviews(created_at,id) WHERE status='pending';`;

export function findActiveImport(db: PoolClient, params: [source: string]) {
  return db.query<ImportJob>(
    "SELECT * FROM resource_search_jobs WHERE job_type='import' AND source=$1::jsonb AND status IN ('queued','running','paused') ORDER BY created_at,id LIMIT 1",
    params,
  );
}

export function insertImport(
  db: PoolClient,
  params: [id: string, source: string, cursor: string, total: number | null],
) {
  return db.query<ImportJob>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,job_type,source,cursor,total,resource_track_ids,created_at) VALUES($1,'queued','[]','import',$2,$3,$4,'[]',clock_timestamp()) RETURNING *",
    params,
  );
}

export function writeImportActor(
  db: PoolClient,
  params: [id: string, actor: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET actor=$2 WHERE id=$1",
    params,
  );
}

export function readReviewStatus(db: PoolClient, params: [id: string]) {
  return db.query<{ status: ImportReview["status"] }>(
    "SELECT status FROM resource_import_reviews WHERE id=$1",
    params,
  );
}

export function upsertReview(
  db: PoolClient,
  params: [id: string, jobId: string, payload: string, reopen: boolean],
) {
  return db.query<{ id: string }>(
    "INSERT INTO resource_import_reviews(id,job_id,payload) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload,status='pending',track_id=NULL,updated_at=now() WHERE $4::boolean AND resource_import_reviews.status='resolved' RETURNING id",
    params,
  );
}

export function countPendingReviews(db: DatabaseQuery) {
  return db.query<{ count: string }>(
    "SELECT count(*) AS count FROM resource_import_reviews WHERE status='pending'",
  );
}

export function listPendingReviews(
  db: DatabaseQuery,
  params: [offset: number],
) {
  return db.query<ReviewListEntry>(
    "SELECT id,payload,created_at FROM resource_import_reviews WHERE status='pending' ORDER BY created_at,id LIMIT 30 OFFSET $1",
    params,
  );
}

export function lockReview(db: PoolClient, params: [id: string]) {
  return db.query<ImportReview>(
    "SELECT * FROM resource_import_reviews WHERE id=$1 FOR UPDATE",
    params,
  );
}

export function resolveReview(
  db: PoolClient,
  params: [id: string, status: ImportReview["status"], trackId: string | null],
) {
  return db.query(
    "UPDATE resource_import_reviews SET status=$2,track_id=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

export function setPage(
  db: DatabaseQuery,
  params: [id: string, cursor: string, total: number | null | undefined],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,total=$3,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function completeImport(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET status='completed',current_title=NULL,failures='[]',updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function setCursor(
  db: DatabaseQuery,
  params: [id: string, cursor: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function readFingerprint(
  db: DatabaseQuery,
  params: [sourceKey: string, bvid: string | undefined],
) {
  return db.query<{ fingerprint: string }>(
    "SELECT fingerprint FROM resource_import_seen WHERE source_key=$1 AND bvid=$2",
    params,
  );
}

export function saveFingerprint(
  db: PoolClient,
  params: [
    sourceKey: string,
    bvid: string | undefined,
    fingerprint: string | null,
  ],
) {
  return db.query(
    "INSERT INTO resource_import_seen(source_key,bvid,fingerprint) VALUES($1,$2,$3) ON CONFLICT(source_key,bvid) DO UPDATE SET fingerprint=excluded.fingerprint,processed_at=now()",
    params,
  );
}

export function markSkipped(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET skipped=skipped+1 WHERE id=$1",
    params,
  );
}

export function completeItem(
  db: PoolClient,
  params: [
    id: string,
    cursor: string,
    added: number,
    pending: number,
    filtered: number,
  ],
) {
  return db.query(
    "UPDATE resource_search_jobs SET cursor=$2,completed=completed+1,added=added+$3,pending=pending+$4,filtered=filtered+$5,failures='[]',updated_at=now() WHERE id=$1",
    params,
  );
}

export function failMissingSource(
  db: DatabaseQuery,
  params: [id: string, failures: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET status='failed',retry_not_before=NULL,current_title=NULL,failures=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function pauseImport(
  db: DatabaseQuery,
  params: [id: string, until: string | null, failures: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET status='paused',retry_not_before=$2,failures=$3,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}
