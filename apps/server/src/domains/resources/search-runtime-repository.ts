import type { DatabaseQuery } from "../../db/database.js";
import type { SearchPolicyState } from "@atlas/bilibili";

export function initializeSchema(db: DatabaseQuery) {
  return db.query(`CREATE TABLE IF NOT EXISTS search_runtime_state(id text PRIMARY KEY,data jsonb NOT NULL);
 CREATE TABLE IF NOT EXISTS search_request_cache(key text PRIMARY KEY,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());`);
}

export function loadState(db: DatabaseQuery) {
  return db.query<{ data: SearchPolicyState }>(
    "SELECT data FROM search_runtime_state WHERE id='adaptive-v1'",
  );
}

export function saveState(db: DatabaseQuery, params: [data: string]) {
  return db.query(
    "INSERT INTO search_runtime_state(id,data) VALUES('adaptive-v1',$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
    params,
  );
}

export function loadCache(db: DatabaseQuery, params: [key: string]) {
  return db.query<{ data: unknown }>(
    "SELECT data FROM search_request_cache WHERE key=$1 AND updated_at>now()-interval '7 days'",
    params,
  );
}

export function saveCache(
  db: DatabaseQuery,
  params: [key: string, data: string],
) {
  return db.query(
    "INSERT INTO search_request_cache(key,data) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET data=EXCLUDED.data,updated_at=now()",
    params,
  );
}

export function deleteCache(db: DatabaseQuery, params: [key: string]) {
  return db.query("DELETE FROM search_request_cache WHERE key=$1", params);
}
