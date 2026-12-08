import type { PoolClient } from "pg";
import type {
  CatalogSong,
  CatalogTag,
  CatalogUploader,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import type { DatabaseQuery } from "@/infra/db/database.js";

// updated_at 以完整精度的文字返回，作为乐观锁比较用的不透明标记
const stamp = "to_json(updated_at)#>>'{}' AS updated_at";

const songColumns = `id,title,artist,aliases,keywords,group_id,note,status,${stamp},
  coalesce((SELECT array_agg(tag_id ORDER BY tag_id) FROM song_tags WHERE song_id=songs.id),'{}') AS tag_ids`;
const videoColumns = `id,bvid,page,song_id,title,part_title,uploader_mid,duration_sec,
  priority,status,vocal,available,source,source_tags,keywords,note,${stamp},
  coalesce((SELECT array_agg(tag_id ORDER BY tag_id) FROM video_tags WHERE video_id=videos.id),'{}') AS tag_ids`;
const tagColumns = `id,name,scope,kind,sidebar_group,sort_order,aliases,${stamp}`;
const uploaderColumns = `mid,name,${stamp}`;

type Row = Record<string, unknown>;
const number = (value: unknown) => (value === null ? null : Number(value));

export const toSong = (row: Row): CatalogSong => ({
  id: row.id as string,
  title: row.title as string,
  artist: row.artist as string,
  aliases: row.aliases as string[],
  keywords: row.keywords as string[],
  groupId: row.group_id as string | null,
  note: row.note as string,
  status: row.status as CatalogSong["status"],
  tagIds: row.tag_ids as string[],
  updatedAt: row.updated_at as string,
});

export const toVideo = (row: Row): CatalogVideo => ({
  id: row.id as string,
  bvid: row.bvid as string,
  page: row.page as number,
  songId: row.song_id as string | null,
  title: row.title as string,
  partTitle: row.part_title as string,
  uploaderMid: number(row.uploader_mid),
  durationSec: row.duration_sec as number | null,
  priority: Number(row.priority),
  status: row.status as CatalogVideo["status"],
  vocal: row.vocal as CatalogVideo["vocal"],
  available: row.available as boolean,
  source: row.source as string,
  sourceTags: row.source_tags as string[],
  keywords: row.keywords as string[],
  note: row.note as string,
  tagIds: row.tag_ids as string[],
  updatedAt: row.updated_at as string,
});

export const toTag = (row: Row): CatalogTag => ({
  id: row.id as string,
  name: row.name as string,
  scope: row.scope as CatalogTag["scope"],
  kind: row.kind as CatalogTag["kind"],
  group: row.sidebar_group as string | null,
  order: row.sort_order as number | null,
  aliases: row.aliases as string[],
  updatedAt: row.updated_at as string,
});

export const toUploader = (row: Row): CatalogUploader => ({
  mid: Number(row.mid),
  name: row.name as string,
  updatedAt: row.updated_at as string,
});

/**
 * 读取全部歌曲、资源、标签与 UP 主
 * @param db 数据库查询对象（应处于只读快照事务中，保证几张表一致）
 * @param includeRejected 是否包含已排除与待确认的记录（管理视图）
 */
export async function readAll(db: DatabaseQuery, includeRejected: boolean) {
  // 待确认（pending）与已排除的不对外显示
  const visibleSongs = includeRejected ? "" : " WHERE status<>'excluded'";
  const visibleVideos = includeRejected
    ? ""
    : " WHERE status NOT IN ('rejected','pending')";
  const [songs, videos, tags, uploaders, version] = await Promise.all([
    db.query(
      `SELECT ${songColumns} FROM songs${visibleSongs} ORDER BY created_at,id`,
    ),
    db.query(
      `SELECT ${videoColumns} FROM videos${visibleVideos} ORDER BY created_at,id`,
    ),
    db.query(`SELECT ${tagColumns} FROM tags ORDER BY id`),
    db.query(`SELECT ${uploaderColumns} FROM uploaders ORDER BY mid`),
    db.query<{ version: string }>(
      "SELECT coalesce(max(id),0)::text AS version FROM audit_log",
    ),
  ]);
  return {
    version: version.rows[0]!.version,
    songs: songs.rows.map(toSong),
    videos: videos.rows.map(toVideo),
    tags: tags.rows.map(toTag),
    uploaders: uploaders.rows.map(toUploader),
  };
}

const tables = { song: "songs", video: "videos", tag: "tags" } as const;
const columns = { song: songColumns, video: videoColumns, tag: tagColumns };
const mappers = { song: toSong, video: toVideo, tag: toTag };

/**
 * 在事务中锁定并读取一条记录
 * @returns 记录；不存在时为 null
 */
export async function lockOne<E extends keyof typeof tables>(
  client: PoolClient,
  entity: E,
  id: string,
): Promise<ReturnType<(typeof mappers)[E]> | null> {
  const result = await client.query(
    `SELECT ${columns[entity]} FROM ${tables[entity]} WHERE id=$1 FOR UPDATE`,
    [id],
  );
  const row = result.rows[0];
  return row ? (mappers[entity](row) as ReturnType<(typeof mappers)[E]>) : null;
}

/** 按 id 读取一条记录（不加锁） */
export async function readOne<E extends keyof typeof tables>(
  db: DatabaseQuery,
  entity: E,
  id: string,
): Promise<ReturnType<(typeof mappers)[E]> | null> {
  const result = await db.query(
    `SELECT ${columns[entity]} FROM ${tables[entity]} WHERE id=$1`,
    [id],
  );
  const row = result.rows[0];
  return row ? (mappers[entity](row) as ReturnType<(typeof mappers)[E]>) : null;
}

/** 查询哪些标签存在，以及各自的范围 */
export async function tagScopesOf(client: PoolClient, ids: readonly string[]) {
  const result = await client.query<{ id: string; scope: string }>(
    "SELECT id,scope FROM tags WHERE id=ANY($1)",
    [ids],
  );
  return new Map(result.rows.map((row) => [row.id, row.scope]));
}

/** 标签当前挂在哪些歌曲和资源上 */
export async function tagUsage(client: PoolClient, id: string) {
  const [songs, videos] = await Promise.all([
    client.query<{ id: string }>(
      "SELECT song_id AS id FROM song_tags WHERE tag_id=$1 ORDER BY song_id",
      [id],
    ),
    client.query<{ id: string }>(
      "SELECT video_id AS id FROM video_tags WHERE tag_id=$1 ORDER BY video_id",
      [id],
    ),
  ]);
  return {
    songIds: songs.rows.map((row) => row.id),
    videoIds: videos.rows.map((row) => row.id),
  };
}

/** 歌曲下仍挂着的资源 */
export async function videosOfSong(client: PoolClient, id: string) {
  const result = await client.query<{ id: string }>(
    "SELECT id FROM videos WHERE song_id=$1 ORDER BY id",
    [id],
  );
  return result.rows.map((row) => row.id);
}

/** 整体替换一条记录的标签 */
export async function replaceTags(
  client: PoolClient,
  entity: "song" | "video",
  id: string,
  tagIds: readonly string[],
) {
  const table = entity === "song" ? "song_tags" : "video_tags";
  const column = entity === "song" ? "song_id" : "video_id";
  await client.query(`DELETE FROM ${table} WHERE ${column}=$1`, [id]);
  if (tagIds.length)
    await client.query(
      `INSERT INTO ${table}(${column},tag_id) SELECT $1,unnest($2::text[])`,
      [id, tagIds],
    );
}

/** 恢复被删除标签原来的挂载关系（只恢复仍存在的记录） */
export async function restoreTagUsage(
  client: PoolClient,
  id: string,
  usage: { songIds: readonly string[]; videoIds: readonly string[] },
) {
  await client.query(
    `INSERT INTO song_tags(song_id,tag_id) SELECT s.id,$1 FROM songs s
      WHERE s.id=ANY($2) ON CONFLICT DO NOTHING`,
    [id, usage.songIds],
  );
  await client.query(
    `INSERT INTO video_tags(video_id,tag_id) SELECT v.id,$1 FROM videos v
      WHERE v.id=ANY($2) ON CONFLICT DO NOTHING`,
    [id, usage.videoIds],
  );
}

const songWritable = {
  title: "title",
  artist: "artist",
  aliases: "aliases",
  keywords: "keywords",
  groupId: "group_id",
  note: "note",
  status: "status",
} as const;
const videoWritable = {
  bvid: "bvid",
  page: "page",
  songId: "song_id",
  title: "title",
  partTitle: "part_title",
  uploaderMid: "uploader_mid",
  durationSec: "duration_sec",
  priority: "priority",
  status: "status",
  vocal: "vocal",
  available: "available",
  source: "source",
  sourceTags: "source_tags",
  keywords: "keywords",
  note: "note",
} as const;
const tagWritable = {
  name: "name",
  scope: "scope",
  kind: "kind",
  group: "sidebar_group",
  order: "sort_order",
  aliases: "aliases",
} as const;
const writable = { song: songWritable, video: videoWritable, tag: tagWritable };

function assignments(entity: keyof typeof tables, fields: Row) {
  const map = writable[entity] as Record<string, string>;
  return Object.entries(fields).flatMap(([key, value]) =>
    map[key] ? [[map[key], value] as const] : [],
  );
}

/** 插入一条记录（不含标签） */
export async function insertOne(
  client: PoolClient,
  entity: keyof typeof tables,
  id: string,
  fields: Row,
  extra: Record<string, unknown> = {},
) {
  const pairs = [
    ["id", id] as const,
    ...assignments(entity, fields),
    ...Object.entries(extra),
  ];
  await client.query(
    `INSERT INTO ${tables[entity]}(${pairs.map(([column]) => column).join(",")})
      VALUES(${pairs.map((_, i) => "$" + (i + 1)).join(",")})`,
    pairs.map(([, value]) => value),
  );
}

/** 更新一条记录的列，并刷新 updated_at（同一事务内多次更新也互不相同） */
export async function updateOne(
  client: PoolClient,
  entity: keyof typeof tables,
  id: string,
  fields: Row,
  extra: Record<string, unknown> = {},
) {
  const pairs = [...assignments(entity, fields), ...Object.entries(extra)];
  await client.query(
    `UPDATE ${tables[entity]} SET ${[
      ...pairs.map(([column], i) => column + "=$" + (i + 2)),
      "updated_at=clock_timestamp()",
    ].join(",")} WHERE id=$1`,
    [id, ...pairs.map(([, value]) => value)],
  );
}

export async function deleteOne(
  client: PoolClient,
  entity: keyof typeof tables,
  id: string,
) {
  await client.query(`DELETE FROM ${tables[entity]} WHERE id=$1`, [id]);
}

/**
 * 收录时登记 UP 主：没有就新建；已有且读到的名字非空、和现在不同时更新名字。
 * 名字只来自 B 站，不能手动修改，也不写操作日志
 */
export async function rememberUploader(
  db: DatabaseQuery,
  mid: number,
  name: string,
) {
  await db.query(
    `INSERT INTO uploaders(mid,name) VALUES($1,$2)
      ON CONFLICT (mid) DO UPDATE SET name=EXCLUDED.name,updated_at=clock_timestamp()
      WHERE EXCLUDED.name<>'' AND uploaders.name<>EXCLUDED.name`,
    [mid, name.trim()],
  );
}

/** 记一条报错 */
export async function insertReport(
  client: PoolClient,
  report: { videoId: string; kind: string; note: string; reporter: string },
) {
  await client.query(
    "INSERT INTO reports(video_id,kind,note,reporter) VALUES($1,$2,$3,$4)",
    [report.videoId, report.kind, report.note, report.reporter],
  );
}

/**
 * 关闭这些资源上全部未处理的报错
 * @returns 关闭的报错条数
 */
export async function resolveReports(
  client: PoolClient,
  videoIds: readonly string[],
  resolution: "resolved" | "ignored",
  actor: string,
) {
  const result = await client.query(
    `UPDATE reports SET resolved_at=now(),resolution=$2,resolved_by=$3
      WHERE video_id=ANY($1) AND resolved_at IS NULL`,
    [videoIds, resolution, actor],
  );
  return result.rowCount ?? 0;
}

/** 未处理的报错，按资源分组 */
export async function openReports(db: DatabaseQuery) {
  const result = await db.query<{
    id: string;
    video_id: string;
    kind: string;
    note: string;
    created_at: string;
  }>(
    `SELECT id::text,video_id,kind,note,to_json(created_at)#>>'{}' AS created_at
      FROM reports WHERE resolved_at IS NULL ORDER BY id`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    videoId: row.video_id,
    kind: row.kind,
    note: row.note,
    createdAt: row.created_at,
  }));
}

/** 写一条操作日志，返回日志编号 */
export async function writeAudit(
  client: PoolClient,
  entry: {
    actor: string;
    action: "create" | "update" | "delete" | "revert";
    entity: keyof typeof tables;
    id: string;
    before: unknown;
    after: unknown;
    reverts?: string | null;
  },
) {
  const result = await client.query<{ id: string }>(
    `INSERT INTO audit_log(actor,action,entity,entity_id,before,after,reverts)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`,
    [
      entry.actor,
      entry.action,
      entry.entity,
      entry.id,
      entry.before === null ? null : JSON.stringify(entry.before),
      entry.after === null ? null : JSON.stringify(entry.after),
      entry.reverts ?? null,
    ],
  );
  return result.rows[0]!.id;
}

export interface AuditRow {
  id: string;
  at: string;
  actor: string;
  action: "create" | "update" | "delete" | "revert";
  entity: keyof typeof tables;
  entity_id: string;
  before: Row | null;
  after: Row | null;
  reverts: string | null;
}

const auditColumns =
  "id::text,to_json(at)#>>'{}' AS at,actor,action,entity,entity_id,before,after,reverts::text";

/** 查询一条记录的操作历史，最新的在前 */
export async function listAudit(
  db: DatabaseQuery,
  entity: keyof typeof tables,
  id: string,
) {
  const result = await db.query<AuditRow>(
    `SELECT ${auditColumns} FROM audit_log WHERE entity=$1 AND entity_id=$2 ORDER BY id DESC LIMIT 200`,
    [entity, id],
  );
  return result.rows;
}

/** 在事务中锁定一条操作日志 */
export async function lockAudit(client: PoolClient, id: string) {
  const result = await client.query<AuditRow>(
    `SELECT ${auditColumns} FROM audit_log WHERE id=$1 FOR UPDATE`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** 当前最新的曲库修订号 */
export async function currentVersion(db: DatabaseQuery) {
  const result = await db.query<{ version: string }>(
    "SELECT coalesce(max(id),0)::text AS version FROM audit_log",
  );
  return result.rows[0]!.version;
}
