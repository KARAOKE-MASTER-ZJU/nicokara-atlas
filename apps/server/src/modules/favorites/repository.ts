import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";

export interface FavoriteCollection {
  id: string;
  name: string;
  itemIds: string[];
}

export const favoriteCollectionSchema = `CREATE TABLE IF NOT EXISTS user_favorite_collections (
 profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
 id text NOT NULL, name text NOT NULL, item_ids jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(profile_id,id));`;

export const resourcePreferenceSchema = `CREATE TABLE IF NOT EXISTS user_resource_preferences (
  profile_id uuid NOT NULL, track_id text NOT NULL, video_id text NOT NULL,
  PRIMARY KEY (profile_id, track_id)
)`;

export async function listFavoriteItems(db: DatabaseQuery, owner: string) {
  const result = await db.query<{ item_id: string }>(
    "SELECT item_id FROM user_favorites WHERE profile_id=$1 ORDER BY created_at",
    [owner],
  );
  return result.rows.map((row) => row.item_id);
}

export async function initializeCollections(
  client: PoolClient,
  owner: string,
): Promise<FavoriteCollection[]> {
  // Lock per account so membership edits, ordering and legacy heart writes agree.
  await client.query("SELECT id FROM profiles WHERE id=$1 FOR UPDATE", [owner]);
  await client.query(
    `INSERT INTO user_favorite_collections(profile_id,id,name,item_ids)
 SELECT $1,'default','默认收藏夹',COALESCE(jsonb_agg(item_id ORDER BY created_at,item_id),'[]'::jsonb)
 FROM user_favorites WHERE profile_id=$1 ON CONFLICT DO NOTHING`,
    [owner],
  );
  const result = await client.query<{
    id: string;
    name: string;
    item_ids: string[];
  }>(
    "SELECT id,name,item_ids FROM user_favorite_collections WHERE profile_id=$1 ORDER BY (id='default') DESC,created_at,id",
    [owner],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    itemIds: row.item_ids,
  }));
}

export async function saveCollectionItems(
  client: PoolClient,
  owner: string,
  id: string,
  items: string[],
) {
  await client.query(
    "UPDATE user_favorite_collections SET item_ids=$3 WHERE profile_id=$1 AND id=$2",
    [owner, id, JSON.stringify(items)],
  );
}

export async function addFavoriteItems(
  client: PoolClient,
  owner: string,
  ids: string[],
) {
  await client.query(
    "INSERT INTO user_favorites(profile_id,item_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING",
    [owner, ids],
  );
}

export async function removeFavoriteItems(
  client: PoolClient,
  owner: string,
  ids: string[],
) {
  await client.query(
    "DELETE FROM user_favorites WHERE profile_id=$1 AND item_id=ANY($2::text[])",
    [owner, ids],
  );
}

export async function createCollection(
  client: PoolClient,
  owner: string,
  id: string,
  name: string,
) {
  await client.query(
    "INSERT INTO user_favorite_collections(profile_id,id,name) VALUES($1,$2,$3)",
    [owner, id, name],
  );
}

export async function renameCollection(
  client: PoolClient,
  owner: string,
  id: string,
  name: string,
) {
  await client.query(
    "UPDATE user_favorite_collections SET name=$3 WHERE profile_id=$1 AND id=$2",
    [owner, id, name],
  );
}

export async function removeCollection(
  client: PoolClient,
  owner: string,
  id: string,
) {
  await client.query(
    "DELETE FROM user_favorite_collections WHERE profile_id=$1 AND id=$2",
    [owner, id],
  );
}

export async function readResourcePreferences(
  db: DatabaseQuery,
  owner: string,
) {
  const result = await db.query<{ track_id: string; video_id: string }>(
    "SELECT track_id,video_id FROM user_resource_preferences WHERE profile_id=$1",
    [owner],
  );
  return result.rows;
}

export async function deleteResourcePreference(
  db: DatabaseQuery,
  owner: string,
  trackId: string,
) {
  await db.query(
    "DELETE FROM user_resource_preferences WHERE profile_id=$1 AND track_id=$2",
    [owner, trackId],
  );
}

export async function writeResourcePreference(
  db: DatabaseQuery,
  owner: string,
  trackId: string,
  videoId: string,
) {
  // Validate membership and save in one statement against the current shared library.
  const result = await db.query(
    `INSERT INTO user_resource_preferences(profile_id,track_id,video_id)
      SELECT $1,$2,$3 FROM library_state l WHERE l.id='main' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(l.data->'videos') AS video(value)
        JOIN jsonb_array_elements(l.data->'versions') AS version(value) ON version.value->>'id'=video.value->>'songVersionId'
        WHERE video.value->>'id'=$3 AND version.value->>'trackId'=$2)
      ON CONFLICT(profile_id,track_id) DO UPDATE SET video_id=EXCLUDED.video_id RETURNING video_id`,
    [owner, trackId, videoId],
  );
  return result.rows.length > 0;
}

export async function remapFavoriteItem(
  client: PoolClient,
  from: string,
  to: string,
) {
  // Both items can already be favorites. Copy first to retain the existing
  // target and preserve the original timestamp when a new row is needed.
  await client.query(
    `INSERT INTO user_favorites (profile_id, item_id, created_at)
       SELECT profile_id, $2, created_at
       FROM user_favorites
       WHERE item_id = $1
       ON CONFLICT DO NOTHING`,
    [from, to],
  );
  await client.query("DELETE FROM user_favorites WHERE item_id=$1", [from]);
}
