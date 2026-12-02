import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../db/database.js";
import type { LibraryData, LibraryRow, LibraryVideo } from "./model.js";

export function readTaskLibrary(db: DatabaseQuery) {
  return db.query<{ data: LibraryData }>(
    "SELECT data FROM library_state WHERE id='main'",
  );
}

export function lockTaskLibrary(db: PoolClient) {
  return db.query<LibraryRow>(
    "SELECT data,version FROM library_state WHERE id='main' FOR UPDATE",
  );
}

export function writeTaskLibrary(
  db: PoolClient,
  params: [data: LibraryData, version: string],
) {
  return db.query(
    "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
    params,
  );
}

export function copyBackgroundSnapshot(
  db: PoolClient,
  params: [version: string, intervalSeconds: number],
) {
  return db.query(
    `INSERT INTO library_history(version,data)
     SELECT version,data FROM library_state WHERE id='main' AND version=$1
     AND NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at>now()-($2*interval '1 second'))
     ON CONFLICT DO NOTHING`,
    params,
  );
}

export function readUnavailableVideos(db: DatabaseQuery) {
  return db.query<{ video: LibraryVideo }>(
    "SELECT video FROM library_state CROSS JOIN LATERAL jsonb_array_elements(data->'videos') AS resources(video) WHERE library_state.id='main' AND (video->>'available'='false' OR video->'resourceCheck'->>'status'='unavailable' OR video->'tagIds' ? 'resource-unavailable')",
  );
}
