import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ResourceJob } from "@/modules/resources/queue/model.js";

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

export function queueNewMetadataSongs(
  db: PoolClient,
  params: [id: string, tracks: string, actor: string, trackActors: string],
) {
  return db.query<{ id: string }>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at,actor,track_actors) VALUES($1,'queued',$2,'[]',clock_timestamp(),$3,$4) RETURNING id",
    params,
  );
}
