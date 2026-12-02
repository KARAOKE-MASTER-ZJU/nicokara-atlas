import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { ResourceJob, JobStatus } from "./model.js";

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

export function writeAttribution(
  db: PoolClient,
  params: [id: string, pending: number, counts: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET pending=pending+$2,attribution_counts=$3 WHERE id=$1",
    params,
  );
}

export function reviewedResourceIds(db: PoolClient, params: [ids: string[]]) {
  return db.query<{ id: string }>(
    "SELECT id FROM resource_import_reviews WHERE id=ANY($1::text[])",
    params,
  );
}

export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742901)");
}

export function activeForMerge(db: PoolClient) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE WHEN status IN ('running','paused') THEN 0 ELSE 1 END,created_at,id FOR UPDATE",
  );
}

export function replaceTracks(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET track_ids=$2,updated_at=now() WHERE id=$1 RETURNING *",
    params,
  );
}

export function cancelMergedJob(db: PoolClient, params: [id: string]) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status='queued' RETURNING *",
    params,
  );
}

export function updateTrackActors(
  db: PoolClient,
  params: [id: string, trackActors: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET track_actors=$2 WHERE id=$1",
    params,
  );
}

export function insertSearch(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query<ResourceJob>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at) VALUES($1,'queued',$2,'[]',clock_timestamp()) RETURNING *",
    params,
  );
}

export function updateActorAndTracks(
  db: PoolClient,
  params: [id: string, actor: string, trackActors: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET actor=$2,track_actors=$3 WHERE id=$1",
    params,
  );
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

export function addElapsed(
  db: PoolClient,
  params: [id: string, seconds: number],
) {
  return db.query(
    "UPDATE resource_search_jobs SET elapsed_seconds=elapsed_seconds+$2 WHERE id=$1",
    params,
  );
}

export function setResourceTrackIds(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET resource_track_ids=$2 WHERE id=$1",
    params,
  );
}

export function completeRetryStep(
  db: PoolClient,
  params: [id: string, cursor: number, added: number, trackId: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET retry_completed=$2,added=added+$3,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$4),'[]'::jsonb),updated_at=now() WHERE id=$1",
    params,
  );
}

export function completeSearchStep(
  db: PoolClient,
  params: [id: string, cursor: number, added: number, trackId: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET completed=$2,added=added+$3,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$4),'[]'::jsonb),updated_at=now() WHERE id=$1",
    params,
  );
}

export function addSearchResources(
  db: PoolClient,
  params: [id: string, count: number],
) {
  return db.query(
    "UPDATE resource_search_jobs SET added=added+$2 WHERE id=$1",
    params,
  );
}

export function recordSearchFailure(
  db: PoolClient,
  params: [
    id: string,
    cursor: number,
    trackId: string,
    failures: string,
    until: string | null,
  ],
) {
  return db.query(
    "UPDATE resource_search_jobs SET completed=$2,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$3),'[]'::jsonb) || $4::jsonb,current_title=NULL,retry_not_before=$5,status=CASE WHEN $5::timestamptz IS NOT NULL THEN 'paused' ELSE status END,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

export function completeJobIfDone(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET status='completed',current_title=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(track_ids) AND retry_completed>=COALESCE(jsonb_array_length(retry_track_ids),0)",
    params,
  );
}

export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742902)");
}

export function queueNewMetadataSongs(
  db: PoolClient,
  params: [id: string, tracks: string, actor: string, trackActors: string],
) {
  return db.query<{ id: string }>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at,actor,track_actors) VALUES($1,'queued',$2,'[]',clock_timestamp(),$3,$4) RETURNING id",
    params,
  );
}
