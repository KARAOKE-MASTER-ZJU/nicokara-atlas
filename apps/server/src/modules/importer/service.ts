import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import {
  actorKey,
  canManage,
  externalRefPattern,
  fail,
  isRecord,
  newId,
} from "@/modules/catalog/model.js";
import { createJob } from "@/modules/workers/service.js";
import { canSubmitCatalogs } from "@/modules/keys/permissions.js";

// 自动导入时登记新歌的是本站自己（管理员事先打开了开关），不是交目录的导入程序
const autoImporter: Actor = {
  id: "import",
  username: "自动导入",
  kind: "system",
};

/**
 * 企划导入（docs/importer.md）：导入程序把整份歌曲目录交上来，本站按外部编号挑出还没导入过的，
 * 存成预览；确认后（或开了自动导入）新建这些歌。导入过的（含已排除的）以后不再碰
 */

// 一次目录最多多少首
const MAX_SONGS = 20000;
// 导入时每批写入多少首（一个事务）
const SONGS_PER_BATCH = 200;
// 一条分类路径最多几层
const MAX_DEPTH = 8;

export interface ImportSong {
  ref: string;
  group: string | null;
  title: string;
  artist: string;
  aliases: string[];
  // 分类路径，从上级到下级，如 [["偶像大师", "灰姑娘女孩"]]
  categories: string[][];
  note: string;
}
export interface ImportSource {
  id: string;
  name: string;
  enabled: boolean;
  intervalHours: number;
  autoImport: boolean;
  lastRequestedAt: string | null;
}
export interface CatalogSummary {
  id: string;
  source: string;
  total: number;
  newSongs: number;
  reviews: number;
  failures: number;
  status: "pending" | "imported" | "discarded" | "superseded";
  result: { created: number; existing: number } | null;
  receivedAt: string;
  decidedAt: string | null;
}

const sourceColumns = `id,name,enabled,interval_hours AS "intervalHours",
  auto_import AS "autoImport",to_json(last_requested_at)#>>'{}' AS "lastRequestedAt"`;
const summaryColumns = `id::text,source,total,jsonb_array_length(songs) AS "newSongs",
  jsonb_array_length(reviews) AS reviews,jsonb_array_length(failures) AS failures,
  status,result,to_json(received_at)#>>'{}' AS "receivedAt",
  to_json(decided_at)#>>'{}' AS "decidedAt"`;

function requireAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以管理企划导入", "REVIEW_FORBIDDEN");
}

// 交目录、查已有编号：导入程序（API Key）或管理员
function requireImporter(actor: Actor) {
  if (!canSubmitCatalogs(actor) && !canManage(actor))
    throw fail(403, "只有导入程序或管理员可以提交企划目录", "REVIEW_FORBIDDEN");
}

const text = (value: unknown, label: string, max: number, required = false) => {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw fail(400, label + "必须是文字");
  const trimmed = value.trim();
  if (required && !trimmed) throw fail(400, label + "不能为空");
  return trimmed.slice(0, max);
};

/** 校验一首歌；不合法的整份目录不收，错误里带上第几首 */
function parseSong(value: unknown, index: number): ImportSong {
  try {
    if (!isRecord(value)) throw fail(400, "格式不正确");
    const ref = value.ref;
    if (
      typeof ref !== "string" ||
      ref.length > 120 ||
      !externalRefPattern.test(ref)
    )
      throw fail(400, "外部编号格式不正确");
    const group =
      value.group === undefined || value.group === null
        ? null
        : text(value.group, "同曲组", 120, true);
    const list = (input: unknown, label: string) => {
      if (input === undefined) return [];
      if (!Array.isArray(input) || input.length > 50)
        throw fail(400, label + "格式不正确");
      return input;
    };
    const aliases = [
      ...new Set(
        list(value.aliases, "别名").map((item) => text(item, "别名", 200)),
      ),
    ].filter(Boolean);
    const categories = list(value.categories, "分类").map((path) => {
      if (!Array.isArray(path) || !path.length || path.length > MAX_DEPTH)
        throw fail(400, `分类路径应为 1 到 ${MAX_DEPTH} 层`);
      return path.map((name) => text(name, "分类名", 100, true));
    });
    return {
      ref,
      group,
      title: text(value.title, "曲名", 200, true),
      artist: text(value.artist, "演唱者", 200),
      aliases,
      categories,
      note: text(value.note, "备注", 2000),
    };
  } catch (error) {
    throw Object.assign(error as Error, {
      message: `第 ${index + 1} 首：${(error as Error).message}`,
      index,
    });
  }
}

/** 需要人看的情况与采集失败：只做展示，原样保存（限制大小） */
const notes = (value: unknown) =>
  Array.isArray(value) ? value.slice(0, 2000).filter(isRecord) : [];

export async function listSources(db: DatabaseQuery, actor: Actor) {
  requireAdmin(actor);
  const sources = (
    await db.query<ImportSource>(
      `SELECT ${sourceColumns} FROM import_sources ORDER BY id`,
    )
  ).rows;
  const latest = (
    await db.query<CatalogSummary>(
      `SELECT DISTINCT ON (source) ${summaryColumns} FROM import_catalogs
        ORDER BY source,received_at DESC,id DESC`,
    )
  ).rows;
  return sources.map((source) => ({
    ...source,
    latest: latest.find((row) => row.source === source.id) ?? null,
  }));
}

/** 改采集计划：{ enabled?, intervalHours?, autoImport? } */
export async function updateSource(
  db: DatabaseQuery,
  id: string,
  input: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  if (!isRecord(input)) throw fail(400, "格式不正确");
  const sets: string[] = [];
  const values: unknown[] = [id];
  const set = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column}=$${values.length}`);
  };
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw fail(400, "启用状态不正确");
    set("enabled", input.enabled);
  }
  if (input.autoImport !== undefined) {
    if (typeof input.autoImport !== "boolean")
      throw fail(400, "自动导入不正确");
    set("auto_import", input.autoImport);
  }
  if (input.intervalHours !== undefined) {
    const hours = input.intervalHours;
    if (
      !Number.isInteger(hours) ||
      (hours as number) < 1 ||
      (hours as number) > 8760
    )
      throw fail(400, "采集间隔为 1–8760 小时");
    set("interval_hours", hours);
  }
  if (!sets.length) throw fail(400, "没有要修改的设置");
  const row = (
    await db.query<ImportSource>(
      `UPDATE import_sources SET ${sets.join(",")} WHERE id=$1 RETURNING ${sourceColumns}`,
      values,
    )
  ).rows[0];
  if (!row) throw fail(404, "没有这个企划");
  return row;
}

/** 给一个企划建采集任务，交给导入程序（种类 import:<企划>） */
async function requestCollection(
  db: DatabaseQuery,
  source: ImportSource,
  requestedBy: string,
) {
  await db.query(
    "UPDATE import_sources SET last_requested_at=now() WHERE id=$1",
    [source.id],
  );
  return createJob(
    db,
    {
      kind: "import:" + source.id,
      label: "采集 " + source.name,
      params: { source: source.id },
    },
    requestedBy,
  );
}

/** 立即采集（管理员） */
export async function runSource(db: DatabaseQuery, id: string, actor: Actor) {
  requireAdmin(actor);
  const source = (
    await db.query<ImportSource>(
      `SELECT ${sourceColumns} FROM import_sources WHERE id=$1`,
      [id],
    )
  ).rows[0];
  if (!source) throw fail(404, "没有这个企划");
  return (await requestCollection(db, source, actorKey(actor))).job;
}

/** 后台循环顺带调用：启用且到期的企划建采集任务 */
export async function requestDueCollections(db: DatabaseQuery) {
  const due = (
    await db.query<ImportSource>(
      `SELECT ${sourceColumns} FROM import_sources WHERE enabled
        AND (last_requested_at IS NULL
          OR last_requested_at + interval_hours*interval '1 hour' <= now())`,
    )
  ).rows;
  for (const source of due)
    await requestCollection(db, source, "system:import");
  return due.length;
}

/**
 * 导入程序交来一份目录：按编号挑出还没导入过的新歌，存成预览。
 * 开了自动导入、且这次采集没有失败时直接导入
 * @param input { source, jobId?, songs, reviews?, failures? }
 */
export async function receiveCatalog(pool: Pool, input: unknown, actor: Actor) {
  requireImporter(actor);
  if (!isRecord(input)) throw fail(400, "目录格式不正确");
  const source = (
    await pool.query<ImportSource>(
      `SELECT ${sourceColumns} FROM import_sources WHERE id=$1`,
      [input.source],
    )
  ).rows[0];
  if (!source) throw fail(400, "没有这个企划");
  if (!Array.isArray(input.songs) || input.songs.length > MAX_SONGS)
    throw fail(400, `目录应为 0 到 ${MAX_SONGS} 首歌`);
  const songs = input.songs.map(parseSong);
  // 导入程序只交新歌时，用它报的目录总数
  const total =
    Number.isInteger(input.total) && (input.total as number) >= songs.length
      ? (input.total as number)
      : songs.length;
  const reviews = notes(input.reviews);
  // 同一份目录里编号重复的，只留第一首，其余记进需要人看
  const seen = new Set<string>();
  const unique = songs.filter((song) => {
    if (!seen.has(song.ref)) return seen.add(song.ref);
    reviews.push({ kind: "duplicate_ref", ref: song.ref, title: song.title });
    return false;
  });
  const known = new Set(
    (
      await pool.query<{ ref: string }>(
        "SELECT external_ref AS ref FROM songs WHERE external_ref=ANY($1)",
        [unique.map((song) => song.ref)],
      )
    ).rows.map((row) => row.ref),
  );
  const fresh = unique.filter((song) => !known.has(song.ref));
  const failures = notes(input.failures);
  const jobId =
    typeof input.jobId === "string" && /^\d{1,18}$/.test(input.jobId)
      ? input.jobId
      : null;
  await pool.query(
    "UPDATE import_catalogs SET status='superseded',decided_at=now() WHERE source=$1 AND status='pending'",
    [source.id],
  );
  const id = (
    await pool.query<{ id: string }>(
      `INSERT INTO import_catalogs(source,job_id,total,songs,reviews,failures)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id::text`,
      [
        source.id,
        jobId,
        total,
        JSON.stringify(fresh),
        JSON.stringify(reviews),
        JSON.stringify(failures),
      ],
    )
  ).rows[0]!.id;
  // 交目录（导入程序）和登记新歌（本站）是两步：开了自动导入时由本站直接登记
  if (source.autoImport && !failures.length && fresh.length)
    await importCatalog(pool, id, autoImporter);
  return readSummary(pool, id);
}

async function readSummary(db: DatabaseQuery, id: string) {
  const row = (
    await db.query<CatalogSummary>(
      `SELECT ${summaryColumns} FROM import_catalogs WHERE id=$1::bigint`,
      [id],
    )
  ).rows[0];
  if (!row) throw fail(404, "没有这份目录");
  return row;
}

/** 一份目录的完整内容（管理员看预览） */
export async function readCatalogPreview(
  db: DatabaseQuery,
  id: string,
  actor: Actor,
) {
  requireAdmin(actor);
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这份目录");
  const row = (
    await db.query<{
      songs: ImportSong[];
      reviews: unknown[];
      failures: unknown[];
    }>(
      "SELECT songs,reviews,failures FROM import_catalogs WHERE id=$1::bigint",
      [id],
    )
  ).rows[0];
  if (!row) throw fail(404, "没有这份目录");
  return { ...(await readSummary(db, id)), ...row };
}

const fold = (value: string) => value.normalize("NFKC").trim().toLowerCase();
// 同曲组的编号换成本站的组 id（只能是字母数字）
const groupId = (group: string) =>
  "g_" + createHash("sha256").update(group).digest("hex").slice(0, 24);

/**
 * 导入一份待确认的目录：新歌写成已审核。分类路径逐层按名字或别名找（忽略全角半角与大小写），
 * 优先找挂在上一层下面的；找不到就新建在上一层下面。已有分类的上级不改。歌挂到路径上的每一层。
 * 每 200 首一个事务；导入时又被别人建了同编号的，算作已有
 */
export async function applyCatalog(pool: Pool, id: string, actor: Actor) {
  requireAdmin(actor);
  return importCatalog(pool, id, actor);
}

async function importCatalog(pool: Pool, id: string, actor: Actor) {
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这份目录");
  const claimed = (
    await pool.query<{ songs: ImportSong[] }>(
      `UPDATE import_catalogs SET status='imported',decided_at=now(),decided_by=$2
        WHERE id=$1::bigint AND status='pending' RETURNING songs`,
      [id, actorKey(actor)],
    )
  ).rows[0];
  if (!claimed) throw fail(409, "这份目录已经处理过", "CATALOG_DECIDED");
  // 名字（含别名）→ 同名的分类；同名的可能挂在不同上级下
  const named = new Map<string, { id: string; parentId: string | null }[]>();
  const remember = (name: string, id: string, parentId: string | null) => {
    const list = named.get(fold(name)) ?? [];
    if (!list.some((item) => item.id === id)) list.push({ id, parentId });
    named.set(fold(name), list);
  };
  for (const row of (
    await pool.query<{
      id: string;
      name: string;
      aliases: string[];
      parentId: string | null;
    }>(
      'SELECT id,name,aliases,parent_id AS "parentId" FROM categories ORDER BY id',
    )
  ).rows)
    for (const name of [row.name, ...row.aliases])
      remember(name, row.id, row.parentId);
  let created = 0,
    existing = 0;
  for (let i = 0; i < claimed.songs.length; i += SONGS_PER_BATCH) {
    const batch = claimed.songs.slice(i, i + SONGS_PER_BATCH);
    const taken = new Set(
      (
        await pool.query<{ ref: string }>(
          "SELECT external_ref AS ref FROM songs WHERE external_ref=ANY($1)",
          [batch.map((song) => song.ref)],
        )
      ).rows.map((row) => row.ref),
    );
    const changes: unknown[] = [];
    const resolve = (name: string, parentId: string | null) => {
      const list = named.get(fold(name)) ?? [];
      const found = list.find((item) => item.parentId === parentId) ?? list[0];
      if (found) return found.id;
      const id = newId("c");
      changes.push({ type: "category.create", id, data: { name, parentId } });
      remember(name, id, parentId);
      return id;
    };
    let batchCreated = 0;
    for (const song of batch) {
      if (taken.has(song.ref)) {
        existing++;
        continue;
      }
      const categoryIds = new Set<string>();
      // 旧格式的目录没有 categories
      for (const path of song.categories ?? []) {
        let parentId: string | null = null;
        for (const name of path) {
          parentId = resolve(name, parentId);
          categoryIds.add(parentId);
        }
      }
      changes.push({
        type: "song.create",
        data: {
          title: song.title,
          artist: song.artist,
          aliases: song.aliases,
          groupId: song.group ? groupId(song.group) : null,
          note: song.note,
          categoryIds: [...categoryIds],
          externalRef: song.ref,
        },
      });
      batchCreated++;
    }
    try {
      if (changes.length) await applyChanges(pool, changes, actor);
    } catch (error) {
      // 已写入的批次保留；目录回到待确认，再导入时它们算作已有
      await pool.query(
        "UPDATE import_catalogs SET status='pending',decided_at=NULL,decided_by=NULL,result=$2 WHERE id=$1::bigint",
        [id, JSON.stringify({ created, existing })],
      );
      throw error;
    }
    created += batchCreated;
  }
  const result = { created, existing };
  await pool.query("UPDATE import_catalogs SET result=$2 WHERE id=$1::bigint", [
    id,
    JSON.stringify(result),
  ]);
  return readSummary(pool, id);
}

/**
 * 本站已有的外部编号（含已排除的）：导入程序据此只读新歌的详情
 * @param prefix 编号前缀，如 fujiwarahaji:music:
 */
export async function knownRefs(
  db: DatabaseQuery,
  prefix: unknown,
  actor: Actor,
) {
  requireImporter(actor);
  if (
    typeof prefix !== "string" ||
    !/^[a-z0-9]+:[\w:.-]*$/.test(prefix) ||
    prefix.length > 80
  )
    throw fail(400, "编号前缀格式不正确，如 fujiwarahaji:music:");
  const like = prefix.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const rows = await db.query<{ ref: string }>(
    "SELECT external_ref AS ref FROM songs WHERE external_ref LIKE $1 ORDER BY external_ref",
    [like],
  );
  return { refs: rows.rows.map((row) => row.ref) };
}

/** 放弃一份待确认的目录：这次不导入，下次采集还会再列出来 */
export async function discardCatalog(
  db: DatabaseQuery,
  id: string,
  actor: Actor,
) {
  requireAdmin(actor);
  if (!/^\d{1,18}$/.test(id)) throw fail(404, "没有这份目录");
  const result = await db.query(
    `UPDATE import_catalogs SET status='discarded',decided_at=now(),decided_by=$2
      WHERE id=$1::bigint AND status='pending'`,
    [id, actorKey(actor)],
  );
  if (!result.rowCount)
    throw fail(409, "这份目录已经处理过", "CATALOG_DECIDED");
  return readSummary(db, id);
}
