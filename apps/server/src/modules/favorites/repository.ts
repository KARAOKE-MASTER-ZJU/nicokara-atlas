import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { catalogIdPattern } from "@/modules/catalog/model.js";

// 单个收藏合集及其有序条目 ID 列表
export interface FavoriteCollection {
  id: string;
  name: string;
  itemIds: string[];
}

/**
 * 按收藏时间升序查询用户的全部收藏条目 ID
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @returns 收藏条目 ID 列表
 */
export async function listFavoriteItems(db: DatabaseQuery, owner: string) {
  const result = await db.query<{ item_id: string }>(
    "SELECT coalesce(song_id,video_id) AS item_id FROM user_favorites WHERE profile_id=$1 ORDER BY created_at,id",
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
  await client.query(
    "INSERT INTO user_favorite_collections(profile_id,id,name) VALUES ($1,'default','默认收藏夹') ON CONFLICT DO NOTHING",
    [owner],
  );
  const result = await client.query<FavoriteCollection>(
    `SELECT c.id,c.name,
            coalesce(array_agg(coalesce(f.song_id,f.video_id) ORDER BY m.position)
                     FILTER (WHERE f.id IS NOT NULL), '{}'::text[]) AS "itemIds"
       FROM user_favorite_collections c
       LEFT JOIN user_favorite_collection_items m ON (m.profile_id,m.collection_id)=(c.profile_id,c.id)
       LEFT JOIN user_favorites f ON (f.profile_id,f.id)=(m.profile_id,m.favorite_id)
      WHERE c.profile_id=$1
      GROUP BY c.profile_id,c.id
      ORDER BY (c.id='default') DESC,c.created_at,c.id`,
    [owner],
  );
  return result.rows;
}

/** 按前缀查找还在曲库里的条目。锁住目标，避免在本次收藏写入期间被删除。 */
export async function existingFavoriteItems(
  client: PoolClient,
  ids: readonly string[],
) {
  const candidates = ids.filter((id) => catalogIdPattern.test(id));
  const result = await client.query<{ id: string }>(
    `WITH selected_songs AS (
       SELECT id FROM songs WHERE id=ANY($1::text[]) ORDER BY id FOR KEY SHARE
     ), selected_videos AS (
       SELECT id FROM videos WHERE id=ANY($2::text[]) ORDER BY id FOR KEY SHARE
     )
     SELECT id FROM selected_songs UNION ALL SELECT id FROM selected_videos`,
    [
      candidates.filter((id) => id.startsWith("s_")),
      candidates.filter((id) => id.startsWith("v_")),
    ],
  );
  return new Set(result.rows.map((row) => row.id));
}

/** 在事务里保存收藏夹的成员与顺序，只写入有变化的行。 */
export async function saveCollectionItems(
  client: PoolClient,
  owner: string,
  id: string,
  items: string[],
) {
  await client.query(
    `WITH desired AS (
       SELECT f.id AS favorite_id,(entry.ordinality-1)::integer AS position
         FROM unnest($3::text[]) WITH ORDINALITY AS entry(item_id, ordinality)
         JOIN user_favorites f ON f.profile_id=$1 AND coalesce(f.song_id,f.video_id)=entry.item_id
         ORDER BY f.id FOR KEY SHARE OF f
     ), removed AS (
       DELETE FROM user_favorite_collection_items m
        WHERE m.profile_id=$1 AND m.collection_id=$2
          AND NOT EXISTS (SELECT 1 FROM desired d WHERE d.favorite_id=m.favorite_id)
     )
     INSERT INTO user_favorite_collection_items AS m (profile_id,collection_id,favorite_id,position)
       SELECT $1,$2,favorite_id,position FROM desired
       ON CONFLICT (profile_id,favorite_id,collection_id) DO UPDATE SET position=EXCLUDED.position
       WHERE m.position<>EXCLUDED.position`,
    [owner, id, items],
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
    `INSERT INTO user_favorites(profile_id,song_id,video_id)
       SELECT $1,CASE WHEN starts_with(item,'s_') THEN item END,
                 CASE WHEN starts_with(item,'v_') THEN item END
         FROM unnest($2::text[]) AS requested(item)
       ON CONFLICT DO NOTHING`,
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
    "DELETE FROM user_favorites WHERE profile_id=$1 AND (song_id=ANY($2::text[]) OR video_id=ANY($2::text[]))",
    [owner, ids],
  );
}

/** 删除导入来的歌时记录还在，外键不会清收藏，在曲库事务里移除所有用户对它的收藏。 */
export async function removeSongFavorites(client: PoolClient, songId: string) {
  await client.query("DELETE FROM user_favorites WHERE song_id=$1", [songId]);
}

/** 排除资源时记录还在，同样要移除所有用户对它的收藏。 */
export async function removeVideoFavorites(
  client: PoolClient,
  videoId: string,
) {
  await client.query("DELETE FROM user_favorites WHERE video_id=$1", [videoId]);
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
 * 查询用户的全部歌曲优先资源记录
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @returns song_id 与 video_id 记录列表
 */
export async function readResourcePreferences(
  db: DatabaseQuery,
  owner: string,
) {
  const result = await db.query<{ song_id: string; video_id: string }>(
    "SELECT song_id,video_id FROM user_resource_preferences WHERE profile_id=$1",
    [owner],
  );
  return result.rows;
}

/**
 * 删除用户对指定歌曲的优先资源
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @param songId 歌曲 ID
 */
export async function deleteResourcePreference(
  db: DatabaseQuery,
  owner: string,
  songId: string,
) {
  await db.query(
    "DELETE FROM user_resource_preferences WHERE profile_id=$1 AND song_id=$2",
    [owner, songId],
  );
}

/** 改挂或摘下资源时，在曲库事务里清掉所有用户给原歌选的这条资源。 */
export async function clearPreferencesForMovedVideo(
  client: PoolClient,
  videoId: string,
  oldSongId: string,
) {
  await client.query(
    "DELETE FROM user_resource_preferences WHERE video_id=$1 AND song_id=$2",
    [videoId, oldSongId],
  );
}

/**
 * 校验资源仍挂在目标歌曲下，并保存用户的优先资源
 * @param db 数据库查询对象
 * @param owner 用户 ID
 * @param songId 歌曲 ID
 * @param videoId 资源 ID
 * @returns 校验通过并写入成功时返回 true，否则返回 false
 */
export async function writeResourcePreference(
  db: DatabaseQuery,
  owner: string,
  songId: string,
  videoId: string,
) {
  // 与改挂资源的事务互斥，避免刚清掉旧偏好就被并发请求写回。
  const result = await db.query(
    `INSERT INTO user_resource_preferences(profile_id,song_id,video_id)
      SELECT $1,$2,id FROM videos WHERE id=$3 AND song_id=$2 FOR SHARE
      ON CONFLICT(profile_id,song_id) DO UPDATE SET video_id=EXCLUDED.video_id RETURNING video_id`,
    [owner, songId, videoId],
  );
  return result.rows.length > 0;
}
