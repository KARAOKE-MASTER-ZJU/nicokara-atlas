import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import type {
  CatalogArtist,
  CatalogCategory,
  CatalogSong,
  CatalogUploader,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import type { DatabaseQuery } from "@/infra/db/database.js";

// updated_at 以完整精度的文字返回，作为乐观锁比较用的不透明标记
const stamp = "to_json(updated_at)#>>'{}' AS updated_at";

const songFields = `id,title,artists,aliases,keywords,group_id,note,status,${stamp}`;
export const songColumns = `${songFields},
  coalesce((SELECT array_agg(category_id ORDER BY category_id) FROM song_categories WHERE song_id=songs.id),'{}') AS category_ids`;
export const videoColumns = `id,bvid,page,cid,song_id,title,part_title,uploader_mid,duration_sec,
  priority,status,vocal,vocal_scores,season,available,source,source_tags,keywords,note,${stamp}`;
// 公开曲库不带人声分数：人声检测从候选接口读，编辑者用 ?all=1 取全量
export const publicVideoColumns = `id,bvid,page,cid,song_id,title,part_title,uploader_mid,duration_sec,
  priority,status,vocal,available,source,source_tags,keywords,note,${stamp}`;
export const categoryColumns = `id,name,aliases,parent_id,position,${stamp}`;
export const uploaderColumns = `mid,name,${stamp}`;
export const artistColumns = `id,name,aliases,${stamp}`;

type Row = Record<string, unknown>;
const number = (value: unknown) => (value === null ? null : Number(value));

export const toSong = (row: Row): CatalogSong => ({
  id: row.id as string,
  title: row.title as string,
  artists: row.artists as string[],
  aliases: row.aliases as string[],
  keywords: row.keywords as string[],
  groupId: row.group_id as string | null,
  note: row.note as string,
  status: row.status as CatalogSong["status"],
  categoryIds: row.category_ids as string[],
  updatedAt: row.updated_at as string,
});

export const toVideo = (row: Row): CatalogVideo => ({
  id: row.id as string,
  bvid: row.bvid as string,
  page: row.page as number,
  cid: Number(row.cid),
  songId: row.song_id as string | null,
  title: row.title as string,
  partTitle: row.part_title as string,
  uploaderMid: number(row.uploader_mid),
  durationSec: row.duration_sec as number | null,
  priority: Number(row.priority),
  status: row.status as CatalogVideo["status"],
  vocal: row.vocal as CatalogVideo["vocal"],
  ...(row.vocal_scores != null && {
    vocalScores: row.vocal_scores as CatalogVideo["vocalScores"],
  }),
  // 公开列不选 season，这里就不出现；全量列里不在合集的是 null
  ...(row.season !== undefined && {
    season: (row.season ?? null) as CatalogVideo["season"],
  }),
  available: row.available as boolean,
  source: row.source as string,
  sourceTags: row.source_tags as string[],
  keywords: row.keywords as string[],
  note: row.note as string,
  updatedAt: row.updated_at as string,
});

export const toCategory = (row: Row): CatalogCategory => ({
  id: row.id as string,
  name: row.name as string,
  aliases: row.aliases as string[],
  parentId: row.parent_id as string | null,
  position: row.position as number,
  updatedAt: row.updated_at as string,
});

export const toArtist = (row: Row): CatalogArtist => ({
  id: row.id as string,
  name: row.name as string,
  aliases: row.aliases as string[],
  updatedAt: row.updated_at as string,
});

export const toUploader = (row: Row): CatalogUploader => ({
  mid: Number(row.mid),
  name: row.name as string,
  updatedAt: row.updated_at as string,
});

export async function catalogMeta(db: DatabaseQuery) {
  const result = await db.query<{
    epoch: string;
    version: string;
    uploadersUpdatedAt: string | null;
  }>(`
    SELECT epoch, (SELECT coalesce(max(id),0)::text FROM audit_log) AS version,
      (SELECT to_char(max(updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
       FROM uploaders) AS "uploadersUpdatedAt" FROM catalog_meta`);
  return result.rows[0]!;
}

/**
 * 读取全部歌曲、资源、分类与 UP 主
 * @param db 数据库查询对象（应处于只读快照事务中，保证几张表一致）
 * @param includeRejected 是否包含已排除与待确认的记录（管理视图）
 */
export async function readAll(
  db: DatabaseQuery,
  includeRejected: boolean,
  version?: string,
) {
  // 待确认（pending）与已排除的不对外显示
  const visibleSongs = includeRejected ? "" : " WHERE status<>'excluded'";
  const visibleVideos = includeRejected
    ? ""
    : " WHERE status NOT IN ('rejected','pending')";
  const songs = await db.query(
    `SELECT ${songFields},coalesce(sc.category_ids,'{}') AS category_ids
       FROM songs LEFT JOIN (
         SELECT song_id,array_agg(category_id ORDER BY category_id) AS category_ids
         FROM song_categories GROUP BY song_id
       ) sc ON sc.song_id=songs.id${visibleSongs} ORDER BY created_at,id`,
  );
  const videoSelect = includeRejected ? videoColumns : publicVideoColumns;
  const videos = await db.query(
    `SELECT ${videoSelect} FROM videos${visibleVideos} ORDER BY created_at,id`,
  );
  const categories = await db.query(
    `SELECT ${categoryColumns} FROM categories ORDER BY id`,
  );
  const uploaders = await db.query(
    `SELECT ${uploaderColumns} FROM uploaders ORDER BY mid`,
  );
  const artists = await db.query(
    `SELECT ${artistColumns} FROM artists ORDER BY id`,
  );
  return {
    version: version ?? (await currentVersion(db)),
    songs: songs.rows.map(toSong),
    videos: videos.rows.map(toVideo),
    categories: categories.rows.map(toCategory),
    artists: artists.rows.map(toArtist),
    uploaders: uploaders.rows.map(toUploader),
  };
}

const tables = {
  song: "songs",
  video: "videos",
  category: "categories",
  artist: "artists",
} as const;
const columns = {
  song: songColumns,
  video: videoColumns,
  category: categoryColumns,
  artist: artistColumns,
};
const mappers = {
  song: toSong,
  video: toVideo,
  category: toCategory,
  artist: toArtist,
};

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

/** 这些分类里哪些存在 */
export async function existingCategories(
  client: PoolClient,
  ids: readonly string[],
) {
  const result = await client.query<{ id: string }>(
    "SELECT id FROM categories WHERE id=ANY($1)",
    [ids],
  );
  return new Set(result.rows.map((row) => row.id));
}

/** 一个分类和它的全部上级（从自己开始往上），用来检查设上级时会不会成环 */
export async function categoryChain(client: PoolClient, id: string) {
  const result = await client.query<{ id: string }>(
    `WITH RECURSIVE up(id,parent_id,depth) AS (
        SELECT id,parent_id,0 FROM categories WHERE id=$1
        UNION ALL
        SELECT c.id,c.parent_id,up.depth+1 FROM categories c JOIN up ON c.id=up.parent_id
        WHERE up.depth<1000)
      SELECT id FROM up ORDER BY depth`,
    [id],
  );
  return result.rows.map((row) => row.id);
}

/** 分类在一层里的位置 */
export interface CategoryPosition {
  id: string;
  position: number;
}

/**
 * 锁定并读取一层分类的位置，按位置再按 id
 * @param parentId 上级；为空是顶层
 */
export async function lockLevel(
  client: PoolClient,
  parentId: string | null,
): Promise<CategoryPosition[]> {
  const result = await client.query<CategoryPosition>(
    `SELECT id,position FROM categories WHERE parent_id IS NOT DISTINCT FROM $1
      ORDER BY position,id COLLATE "C" FOR UPDATE`,
    [parentId],
  );
  return result.rows;
}

/** 排到这一层最后的位置 */
export async function endOfLevel(client: PoolClient, parentId: string | null) {
  const result = await client.query<{ next: number }>(
    `SELECT coalesce(max(position)+1,0) AS next FROM categories
      WHERE parent_id IS NOT DISTINCT FROM $1`,
    [parentId],
  );
  return result.rows[0]!.next;
}

/** 改一批分类的位置（不刷新 updated_at：位置不算分类本身的内容） */
export async function setPositions(
  client: PoolClient,
  positions: readonly CategoryPosition[],
) {
  await client.query(
    `UPDATE categories c SET position=p.position
      FROM unnest($1::text[],$2::int[]) AS p(id,position) WHERE c.id=p.id`,
    [positions.map((item) => item.id), positions.map((item) => item.position)],
  );
}

/** 删除时记下的分类：分类本身和挂着它的歌 */
export type SubtreeCategory = CatalogCategory & { songIds: string[] };

/**
 * 分类和它的全部下级，上级在前（按层级再按 id），各自带上挂着它的歌曲
 * @param id 子树的根
 */
export async function categorySubtree(
  client: PoolClient,
  id: string,
): Promise<SubtreeCategory[]> {
  const result = await client.query(
    `WITH RECURSIVE down(id,depth) AS (
        SELECT id,0 FROM categories WHERE id=$1
        UNION ALL
        SELECT c.id,down.depth+1 FROM categories c JOIN down ON c.parent_id=down.id
        WHERE down.depth<1000)
      SELECT ${categoryColumns},
        coalesce((SELECT array_agg(song_id ORDER BY song_id) FROM song_categories
          WHERE category_id=categories.id),'{}') AS song_ids
      FROM down JOIN categories USING (id) ORDER BY down.depth,id`,
    [id],
  );
  return result.rows.map((row) => ({
    ...toCategory(row),
    songIds: row.song_ids as string[],
  }));
}

/** 一次删掉一批分类（整棵子树）；歌曲上的挂载随外键删除 */
export async function deleteCategories(
  client: PoolClient,
  ids: readonly string[],
) {
  await client.query("DELETE FROM categories WHERE id=ANY($1)", [ids]);
}

/** 锁定并读取歌曲下的全部资源，包括已排除和待入库的 */
export async function lockVideosOfSong(client: PoolClient, id: string) {
  const result = await client.query(
    `SELECT ${videoColumns} FROM videos WHERE song_id=$1 ORDER BY id FOR UPDATE`,
    [id],
  );
  return result.rows.map(toVideo);
}

/** 整体替换一首歌的分类 */
export async function replaceCategories(
  client: PoolClient,
  songId: string,
  categoryIds: readonly string[],
) {
  await client.query("DELETE FROM song_categories WHERE song_id=$1", [songId]);
  if (categoryIds.length)
    await client.query(
      "INSERT INTO song_categories(song_id,category_id) SELECT $1,unnest($2::text[])",
      [songId, categoryIds],
    );
}

const songWritable = {
  title: "title",
  artists: "artists",
  aliases: "aliases",
  keywords: "keywords",
  groupId: "group_id",
  note: "note",
  status: "status",
} as const;
const videoWritable = {
  bvid: "bvid",
  page: "page",
  cid: "cid",
  songId: "song_id",
  title: "title",
  partTitle: "part_title",
  uploaderMid: "uploader_mid",
  durationSec: "duration_sec",
  priority: "priority",
  status: "status",
  vocal: "vocal",
  vocalScores: "vocal_scores",
  available: "available",
  source: "source",
  sourceTags: "source_tags",
  season: "season",
  keywords: "keywords",
  note: "note",
} as const;
const categoryWritable = {
  name: "name",
  aliases: "aliases",
  parentId: "parent_id",
  // 只在服务器内部写（新建、换上级）；接口上的 category.update 不接受
  position: "position",
} as const;
const artistWritable = { name: "name", aliases: "aliases" } as const;
const writable = {
  song: songWritable,
  video: videoWritable,
  category: categoryWritable,
  artist: artistWritable,
};

function assignments(entity: keyof typeof tables, fields: Row) {
  const map = writable[entity] as Record<string, string>;
  return Object.entries(fields).flatMap(([key, value]) =>
    map[key] ? [[map[key], value] as const] : [],
  );
}

const createdColumns = { createdBy: "created_by", createdAt: "created_at" };
const restoreColumns = {
  song: { ...createdColumns, externalRef: "external_ref" },
  video: {
    ...createdColumns,
    reviewedBy: "reviewed_by",
    checkedAt: "checked_at",
    unavailableReason: "unavailable_reason",
  },
};

/** 撤回只处理当前曲库能读写的字段，以及整条记录恢复时保存的元数据。 */
export function isSnapshotField(
  entity: keyof typeof restoreColumns,
  field: string,
) {
  return (
    field === "id" ||
    field === "updatedAt" ||
    (entity === "song" && field === "categoryIds") ||
    Object.hasOwn(writable[entity], field) ||
    Object.hasOwn(restoreColumns[entity], field)
  );
}

function restorationSql(entity: keyof typeof restoreColumns) {
  const pairs = Object.entries(restoreColumns[entity]).map(
    ([key, column]) => "'" + key + "'," + column,
  );
  return `jsonb_build_object(${pairs.join(",")})`;
}

/** 删除时保存导入身份、原始创建信息和资源复查状态。 */
export async function restorationData(
  db: DatabaseQuery,
  entity: "song" | "video",
  id: string,
) {
  const result = await db.query(
    `SELECT ${restorationSql(entity)} AS data FROM ${tables[entity]} WHERE id=$1`,
    [id],
  );
  return result.rows[0].data as Row;
}

/** 一次读出这一批涉及的同类记录，撤回预览和执行使用相同的快照。 */
export async function revertSnapshots(
  db: DatabaseQuery,
  entity: "song" | "video",
  ids: string[],
) {
  const result = await db.query(
    `SELECT ${columns[entity]},${restorationSql(entity)} AS data
    FROM ${tables[entity]} WHERE id=ANY($1::text[])`,
    [ids],
  );
  return result.rows.map((row) => ({
    ...mappers[entity](row),
    ...(row.data as Row),
  }));
}

/** 插入一条记录（不含歌曲的分类） */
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

// 当前连接池有 8 个连接。并发修改同一行也会等锁，让等待名额的写请求先在进程内排队。
const writers = new WeakMap<
  Pick<Pool, "connect">,
  { active: number; waiting: (() => void)[] }
>();
export async function catalogTransaction<T>(
  pool: Pick<Pool, "connect">,
  write: (client: PoolClient) => Promise<T>,
) {
  let slots = writers.get(pool);
  if (!slots) {
    slots = { active: 0, waiting: [] };
    writers.set(pool, slots);
  }
  if (slots.active < 4) slots.active++;
  else {
    const ready = Promise.withResolvers<void>();
    slots.waiting.push(ready.resolve);
    await ready.promise;
  }
  try {
    return await transaction(pool, write);
  } finally {
    const next = slots.waiting.shift();
    if (next) next();
    else slots.active--;
  }
}

/**
 * 收录时登记 UP 主：没有就新建；已有且读到的名字非空、和现在不同时更新名字。
 * 名字只来自 B 站，不能手动修改，也不写操作日志
 */
export async function rememberUploader(pool: Pool, mid: number, name: string) {
  // UP 主不写操作日志，时间戳必须随提交严格递增，避免同时改名时跳过后提交的记录。
  await catalogTransaction(pool, async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('nicokara-atlas:uploaders-write', 0))",
    );
    await client.query(
      `INSERT INTO uploaders(mid,name,updated_at)
       VALUES($1,$2,greatest(clock_timestamp(),(SELECT max(updated_at) FROM uploaders)+interval '1 microsecond'))
       ON CONFLICT (mid) DO UPDATE SET name=EXCLUDED.name,updated_at=EXCLUDED.updated_at
       WHERE EXCLUDED.name<>'' AND uploaders.name<>EXCLUDED.name`,
      [mid, name.trim()],
    );
  });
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
  actor: string,
) {
  const result = await client.query(
    `UPDATE reports SET resolved_at=now(),resolved_by=$2
      WHERE video_id=ANY($1) AND resolved_at IS NULL`,
    [videoIds, actor],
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

export interface AuditEntry {
  actor: string;
  action: AuditRow["action"];
  entity: keyof typeof tables;
  id: string;
  before: unknown;
  after: unknown;
  reverts?: string | null;
  batchId?: string;
}

/** 先完成业务写入和校验，再按变更顺序分配日志编号。取锁后不再申请曲库行锁。 */
export async function writeAudits(
  client: PoolClient,
  entries: readonly AuditEntry[],
) {
  if (!entries.length) return [];
  const data = JSON.stringify(entries);
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('nicokara-atlas:catalog-write', 0))",
  );
  const result = await client.query<{ id: string; entity_id: string }>(
    `INSERT INTO audit_log(actor,action,entity,entity_id,before,after,reverts,revert_batch_id)
     SELECT item->>'actor',item->>'action',item->>'entity',item->>'id',
            nullif(item->'before','null'::jsonb),nullif(item->'after','null'::jsonb),
            (item->>'reverts')::bigint,(item->>'batchId')::bigint
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS a(item, pos)
      ORDER BY pos RETURNING id::text,entity_id`,
    [data],
  );
  return result.rows;
}

export interface AuditRow {
  id: string;
  at: string;
  actor: string;
  action: "create" | "update" | "delete" | "revert" | "reorder";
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
    `SELECT ${auditColumns} FROM audit_log WHERE entity=$1 AND entity_id=$2 ORDER BY audit_log.id DESC LIMIT 200`,
    [entity, id],
  );
  return result.rows;
}

/** 当前最新的曲库修订号 */
export async function currentVersion(db: DatabaseQuery) {
  const result = await db.query<{ version: string }>(
    "SELECT coalesce(max(id),0)::text AS version FROM audit_log",
  );
  return result.rows[0]!.version;
}
