import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";

// 单个收藏合集及其有序条目 ID 列表
export interface FavoriteCollection {
  id: string;
  name: string;
  itemIds: string[];
}

// 用户收藏合集表建表 SQL
export const favoriteCollectionSchema = `CREATE TABLE IF NOT EXISTS user_favorite_collections (
 profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
 id text NOT NULL, name text NOT NULL, item_ids jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(profile_id,id));`;

// 用户曲目优先视频偏好表建表 SQL
export const resourcePreferenceSchema = `CREATE TABLE IF NOT EXISTS user_resource_preferences (
  profile_id uuid NOT NULL, track_id text NOT NULL, video_id text NOT NULL,
  PRIMARY KEY (profile_id, track_id)
)`;

/**
 * 按收藏时间升序查询用户的全部收藏条目 ID
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @returns 收藏条目 ID 列表
 */
export async function listFavoriteItems(db: DatabaseQuery, owner: string) {
  const result = await db.query<{ item_id: string }>(
    "SELECT item_id FROM user_favorites WHERE profile_id=$1 ORDER BY created_at",
    [owner],
  );
  return result.rows.map((row) => row.item_id);
}

/**
 * 锁定账号行、惰性初始化默认收藏夹，并返回该账号的全部收藏合集
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @returns 默认收藏夹排在首位的合集数组
 */
export async function initializeCollections(
  client: PoolClient,
  owner: string,
): Promise<FavoriteCollection[]> {
  // 对账号行加 FOR UPDATE 锁，串行化合集归属变更、排序与收藏开关写入
  await client.query("SELECT id FROM profiles WHERE id=$1 FOR UPDATE", [owner]);
  // 首次访问时将历史 user_favorites 条目回填进默认收藏夹
  await client.query(
    `INSERT INTO user_favorite_collections(profile_id,id,name,item_ids)
 SELECT $1,'default','默认收藏夹',COALESCE(jsonb_agg(item_id ORDER BY created_at,item_id),'[]'::jsonb)
 FROM user_favorites WHERE profile_id=$1 ON CONFLICT DO NOTHING`,
    [owner],
  );
  // 查询全部合集，保证 default 固定在最前，其余按创建时间排序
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

/**
 * 覆盖保存指定合集的条目 ID 数组
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param id 合集 ID
 * @param items 新的有序条目 ID 列表
 */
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

/**
 * 批量写入用户收藏条目，已存在的记录自动跳过
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param ids 待收藏的条目 ID 列表
 */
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

/**
 * 批量删除用户收藏条目
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param ids 待取消收藏的条目 ID 列表
 */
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

/**
 * 新建一条空收藏合集记录
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param id 合集 ID
 * @param name 合集名称
 */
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

/**
 * 更新指定收藏合集的名称
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param id 合集 ID
 * @param name 新名称
 */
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

/**
 * 删除指定收藏合集记录
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @param id 合集 ID
 */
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

/**
 * 查询用户的全部曲目视频偏好记录
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @returns track_id 与 video_id 记录列表
 */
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

/**
 * 删除用户对指定曲目的优先视频偏好
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @param trackId 曲目 ID
 */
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

/**
 * 原子校验视频仍属于目标曲目并保存用户的优先视频偏好
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @param trackId 曲目 ID
 * @param videoId 视频资源 ID
 * @returns 校验通过并写入成功时返回 true，否则返回 false
 */
export async function writeResourcePreference(
  db: DatabaseQuery,
  owner: string,
  trackId: string,
  videoId: string,
) {
  // 在单条 SQL 中对照当前主曲库 JSONB 校验 videoId -> songVersionId -> trackId 归属并 upsert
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

/**
 * 合并曲目或演唱版本时，将旧条目 ID 的收藏记录迁移至目标 ID
 * @param client 事务内的数据库连接
 * @param from 被合并的旧条目 ID
 * @param to 保留的目标条目 ID
 */
export async function remapFavoriteItem(
  client: PoolClient,
  from: string,
  to: string,
) {
  // 复制时保留原收藏时间，目标 ID 已存在收藏则跳过，随后清理旧 ID 记录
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
