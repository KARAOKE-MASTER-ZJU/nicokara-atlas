import type { PoolClient } from "pg";
import type { FujiSong, LlSong } from "./model.js";

export function saveBandoriReview(
  db: PoolClient,
  params: [id: string, reason: string, evidence: unknown],
) {
  return db.query(
    "INSERT INTO metadata_reviews(id,reason,evidence) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET reason=EXCLUDED.reason,evidence=EXCLUDED.evidence",
    params,
  );
}

export function readFujiSources(db: PoolClient) {
  return db.query<{ source_data: { fuji?: FujiSong } }>(
    "SELECT source_data FROM metadata_entities WHERE project_id='idolmaster' AND kind='track'",
  );
}

export function readLlSources(db: PoolClient) {
  return db.query<{ source_data: { llfans?: LlSong } }>(
    "SELECT source_data FROM metadata_entities WHERE kind='track' AND project_id='love-live'",
  );
}

export function clearRemovedEntityReferences(
  db: PoolClient,
  params: [ids: string[]],
) {
  return db.query(
    "UPDATE metadata_entities SET library_entity_id=NULL WHERE library_entity_id=ANY($1::text[])",
    params,
  );
}

export function copyFavorites(
  db: PoolClient,
  params: [from: string, to: string],
) {
  return db.query(
    "INSERT INTO user_favorites(profile_id,item_id,created_at) SELECT profile_id,$2,created_at FROM user_favorites WHERE item_id=$1 ON CONFLICT DO NOTHING",
    params,
  );
}

export function deleteFavorites(db: PoolClient, params: [id: string]) {
  return db.query("DELETE FROM user_favorites WHERE item_id=$1", params);
}

export function remapEntityReferences(
  db: PoolClient,
  params: [from: string, to: string],
) {
  return db.query(
    "UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1",
    params,
  );
}

export function setEntityReference(
  db: PoolClient,
  params: [id: string, libraryId: string],
) {
  return db.query(
    "UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1",
    params,
  );
}

export function saveReview(
  db: PoolClient,
  params: [id: string, reason: string, evidence: unknown],
) {
  return db.query(
    "INSERT INTO metadata_reviews(id,reason,evidence) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET evidence=excluded.evidence",
    params,
  );
}

export function markEntityImported(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE metadata_entities SET library_entity_id=$1 WHERE id=$1",
    params,
  );
}

export function saveProject(
  db: PoolClient,
  params: [id: string, name: string, source: string],
) {
  return db.query(
    "INSERT INTO metadata_projects(id,name,source) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=excluded.name,source=excluded.source",
    params,
  );
}

export function saveEntity(
  db: PoolClient,
  params: [id: string, kind: string, projectId: string, data: unknown],
) {
  return db.query(
    "INSERT INTO metadata_entities(id,kind,project_id,source_data) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET source_data=excluded.source_data,updated_at=now()",
    params,
  );
}

export function saveSource(
  db: PoolClient,
  params: [
    id: string,
    entityId: string,
    sourceId: string,
    url: string,
    at: string,
  ],
) {
  return db.query(
    "INSERT INTO metadata_sources(id,entity_id,source_id,url,collected_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id,entity_id) DO UPDATE SET url=excluded.url,collected_at=excluded.collected_at",
    params,
  );
}

export function setVersionTrack(
  db: PoolClient,
  params: [versionId: string, trackId: string],
) {
  return db.query(
    "INSERT INTO metadata_version_tracks(version_id,track_id) VALUES($1,$2) ON CONFLICT(version_id) DO UPDATE SET track_id=excluded.track_id",
    params,
  );
}

export function clearVersionPerformers(
  db: PoolClient,
  params: [versionId: string],
) {
  return db.query(
    "DELETE FROM metadata_version_performers WHERE version_id=$1",
    params,
  );
}

export function linkPerformer(
  db: PoolClient,
  params: [versionId: string, performerId: string],
) {
  return db.query(
    "INSERT INTO metadata_version_performers(version_id,performer_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    params,
  );
}
