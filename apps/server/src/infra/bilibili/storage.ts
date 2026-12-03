import type { SearchPolicyState, SearchStorage } from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";

// Bilibili descriptions occasionally contain NUL or isolated surrogates. PostgreSQL
// jsonb rejects both; literal escapes and valid supplementary characters must survive.
export function serializeSearchJson(data: unknown) {
  return JSON.stringify(data, (_key, value) =>
    typeof value === "string"
      ? value.toWellFormed().replace(/\u0000/g, "")
      : value,
  );
}

export async function restoreSearchPolicy(db: DatabaseQuery) {
  await db.query(`CREATE TABLE IF NOT EXISTS search_runtime_state(id text PRIMARY KEY,data jsonb NOT NULL);
 CREATE TABLE IF NOT EXISTS search_request_cache(key text PRIMARY KEY,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());`);
  const state = await db.query<{ data: SearchPolicyState }>(
    "SELECT data FROM search_runtime_state WHERE id='adaptive-v1'",
  );
  return {
    state: state.rows[0]?.data,
    async save(data: SearchPolicyState) {
      await db.query(
        "INSERT INTO search_runtime_state(id,data) VALUES('adaptive-v1',$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
        [JSON.stringify(data)],
      );
    },
  };
}

export function createSearchStorage(db: DatabaseQuery): SearchStorage {
  return {
    async get(key) {
      const result = await db.query<{ data: unknown }>(
        "SELECT data FROM search_request_cache WHERE key=$1 AND updated_at>now()-interval '7 days'",
        [key],
      );
      return result.rows[0]?.data;
    },
    async put(key, data) {
      await db.query(
        "INSERT INTO search_request_cache(key,data) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET data=EXCLUDED.data,updated_at=now()",
        [key, serializeSearchJson(data)],
      );
    },
    async delete(key) {
      await db.query("DELETE FROM search_request_cache WHERE key=$1", [key]);
    },
  };
}
