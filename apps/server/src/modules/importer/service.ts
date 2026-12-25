import {
  automaticImportReviewKinds,
  importReviewDefinition,
  importedWithoutArtistSource,
} from "@atlas/shared/rules/import-reviews";
import {
  openReviewRows,
  previewReviewColumns,
  type ReviewEntry,
} from "./reviews.js";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { catalogTransaction } from "@/modules/catalog/repository.js";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import {
  lockCategoryNames,
  lookupCategoryNames,
} from "@/modules/catalog/category-names.js";
import {
  lockArtistNames,
  missingArtists,
} from "@/modules/catalog/artist-names.js";
import {
  actorKey,
  canManage,
  externalRefPattern,
  parseUniqueTexts,
  fail,
  isRecord,
  newId,
  parseArtistFields,
} from "@/modules/catalog/model.js";
import { createJob, requireNotStopped } from "@/modules/workers/service.js";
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
// 一次目录最多带多少个演唱者
const MAX_ARTISTS = 5000;
// 补建演唱者时每次写入多少行
const ARTISTS_PER_BATCH = 500;
// 导入时每批写入多少首（一个事务）
const SONGS_PER_BATCH = 200;
// 一条分类路径最多几层
const MAX_DEPTH = 8;

export interface ImportSong {
  ref: string;
  group: string | null;
  title: string;
  artists: string[];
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
  status: "pending" | "imported" | "discarded" | "superseded" | "completed";
  result: { created: number; existing: number } | null;
  receivedAt: string;
  decidedAt: string | null;
}

const sourceColumns = `id,name,enabled,interval_hours AS "intervalHours",
  auto_import AS "autoImport",to_json(last_requested_at)#>>'{}' AS "lastRequestedAt"`;
const catalogColumns = `c.id::text,c.source,c.total,jsonb_array_length(c.songs) AS "newSongs",
  c.status,c.result,to_json(c.received_at)#>>'{}' AS "receivedAt",
  to_json(c.decided_at)#>>'{}' AS "decidedAt"`;
const summaryColumns = `${catalogColumns},jsonb_array_length(c.failures) AS failures,
  (SELECT count(*)::int FROM (${openReviewRows}) pending) AS reviews`;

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

const validRef = (ref: unknown): ref is string =>
  typeof ref === "string" && ref.length <= 120 && externalRefPattern.test(ref);

/** 目录里的演唱者：名字加别名；不合法的整份目录不收，错误里带上第几个 */
function parseArtists(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ARTISTS)
    throw fail(400, `演唱者应为 0 到 ${MAX_ARTISTS} 个`);
  return value.map((item, index) => {
    try {
      const { name, aliases } = parseArtistFields(item);
      if (name === undefined) throw fail(400, "演唱者名不能为空");
      return { name, aliases: aliases ?? [] };
    } catch (error) {
      (error as Error).message =
        `第 ${index + 1} 个演唱者：` + (error as Error).message;
      throw error;
    }
  });
}

/**
 * 按名字补建演唱者（忽略大小写、全半角和空白），已有的一律不动。
 * 演唱者只用于搜索，不随新歌等确认：收到目录就建，歌都导入过的企划也能补上
 */
async function addArtists(
  pool: Pool,
  artists: { name: string; aliases: readonly string[] }[],
) {
  if (!artists.length) return;
  await catalogTransaction(pool, async (client) => {
    await lockArtistNames(client);
    const changes = await missingArtists(client, artists);
    for (let i = 0; i < changes.length; i += ARTISTS_PER_BATCH)
      await applyChanges(
        client,
        changes.slice(i, i + ARTISTS_PER_BATCH),
        autoImporter,
      );
  });
}

/** 校验一首歌；不合法的整份目录不收，错误里带上第几首 */
function parseSong(value: unknown, index: number): ImportSong {
  try {
    if (!isRecord(value)) throw fail(400, "格式不正确");
    const ref = value.ref;
    if (!validRef(ref)) throw fail(400, "外部编号格式不正确");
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
      artists: parseUniqueTexts(value.artists, "演唱者"),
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

// 每份目录最多接收 2000 条提示、2000 处失败。
const notes = (value: unknown) =>
  Array.isArray(value) ? value.slice(0, 2000).filter(isRecord) : [];

function parseReview(
  value: Record<string, unknown>,
  index: number,
): ReviewEntry {
  const kind = text(value.kind, "核对原因", 100);
  const detail = text(value.detail, "核对说明", 2000);
  const definition = importReviewDefinition(kind);
  // 旧目录没有可用于补录的完整字段，按只读记录保存。
  if (
    !definition ||
    !Array.isArray(value.artists) ||
    !Array.isArray(value.aliases) ||
    !Array.isArray(value.categories) ||
    typeof value.note !== "string"
  ) {
    return {
      kind,
      detail,
      ref: text(value.ref, "外部编号", 120),
      title: text(value.title, "曲名", 200),
    };
  }
  const song = parseSong(value, index);
  const matches = value.matches;
  if (
    matches !== undefined &&
    (!Array.isArray(matches) || !matches.every(validRef))
  )
    throw fail(400, "候选歌曲编号格式不正确");
  return {
    ...song,
    kind,
    detail,
    section: definition.section,
    ...(matches === undefined ? {} : { matches }),
  };
}

export async function listSources(db: DatabaseQuery, actor: Actor) {
  requireAdmin(actor);
  const sources = (
    await db.query<ImportSource>(
      `SELECT ${sourceColumns} FROM import_sources ORDER BY id`,
    )
  ).rows;
  const latest = (
    await db.query<CatalogSummary>(
      `SELECT ${summaryColumns} FROM (
         SELECT DISTINCT ON (source) * FROM import_catalogs
         ORDER BY source,received_at DESC,id DESC
       ) c`,
      [automaticImportReviewKinds],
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
  const artists = parseArtists(input.artists);
  // 导入程序只交新歌时，用它报的目录总数
  const total =
    Number.isInteger(input.total) && (input.total as number) >= songs.length
      ? (input.total as number)
      : songs.length;
  const rawReviews = notes(input.reviews);
  // 同一份目录里编号重复的只留第一首，其余列入已自动处理。
  const seen = new Set<string>();
  const unique = songs.filter((song) => {
    if (!seen.has(song.ref)) return seen.add(song.ref);
    rawReviews.push({ ...song, kind: "duplicate_ref" });
    return false;
  });
  const reviews = rawReviews.map(parseReview);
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
  if (jobId) await requireNotStopped(pool, jobId);
  await addArtists(pool, artists);
  await pool.query(
    "UPDATE import_catalogs SET status='superseded',decided_at=now() WHERE source=$1 AND status='pending'",
    [source.id],
  );
  const id = (
    await pool.query<{ id: string }>(
      `INSERT INTO import_catalogs(source,job_id,total,songs,reviews,failures,status,decided_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7='completed' THEN now() END) RETURNING id::text`,
      [
        source.id,
        jobId,
        total,
        JSON.stringify(fresh),
        JSON.stringify(reviews),
        JSON.stringify(failures),
        fresh.length ? "pending" : "completed",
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
      `SELECT ${summaryColumns} FROM import_catalogs c WHERE c.id=$2::bigint`,
      [automaticImportReviewKinds, id],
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
    await db.query<
      Omit<CatalogSummary, "reviews" | "failures"> & {
        songs: ImportSong[];
        reviews: ReviewEntry[];
        incomplete: ReviewEntry[];
        ignored: ReviewEntry[];
        reported: ReviewEntry[];
        failures: unknown[];
      }
    >(
      `SELECT ${catalogColumns}, c.songs,c.reviews AS reported,c.failures,
        ${previewReviewColumns}
       FROM import_catalogs c WHERE c.id=$2::bigint`,
      [
        automaticImportReviewKinds,
        id,
        importedWithoutArtistSource.id,
        importedWithoutArtistSource.refPrefix,
      ],
    )
  ).rows[0];
  if (!row) throw fail(404, "没有这份目录");
  const { reported, ...preview } = row;
  return {
    ...preview,
    automatic: reported.filter(
      (item) => importReviewDefinition(item.kind)?.section === "automatic",
    ),
  };
}

export async function setReviewIgnored(
  db: DatabaseQuery,
  source: string,
  input: unknown,
  ignored: boolean,
  actor: Actor,
) {
  requireAdmin(actor);
  if (!isRecord(input) || !validRef(input.ref))
    throw fail(400, "外部编号格式不正确");
  const ref = input.ref;
  const found = await db.query("SELECT id FROM import_sources WHERE id=$1", [
    source,
  ]);
  if (!found.rowCount) throw fail(404, "没有这个企划");
  if (!ignored) {
    await db.query(
      "DELETE FROM import_ignored_refs WHERE source=$1 AND ref=$2",
      [source, ref],
    );
    return;
  }
  const inserted = await db.query(
    `INSERT INTO import_ignored_refs(source,ref,catalog_id)
       SELECT c.source,$2,c.id FROM (
         SELECT id,source,reviews FROM import_catalogs WHERE source=$1 ORDER BY received_at DESC,id DESC LIMIT 1
       ) c WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(c.reviews) n(entry)
                         WHERE n.entry->>'ref'=$2 AND n.entry->>'section'='reviews')
             AND NOT EXISTS (SELECT 1 FROM songs s WHERE s.external_ref=$2)
       ON CONFLICT (source,ref) DO NOTHING`,
    [source, ref],
  );
  if (inserted.rowCount) return;
  const previous = await db.query(
    "SELECT 1 FROM import_ignored_refs WHERE source=$1 AND ref=$2",
    [source, ref],
  );
  if (!previous.rowCount) throw fail(404, "没有可处理的核对项");
}

// 同曲组的编号换成本站的组 id（只能是字母数字）
const groupId = (group: string) =>
  "g_" + createHash("sha256").update(group).digest("hex").slice(0, 24);

/** 同一批里，同名或同一个分类的别名都指向同一条记录，包括刚刚新建的分类。 */
async function importBatch(
  client: PoolClient,
  batch: ImportSong[],
  actor: Actor,
) {
  const labels = new Set(
    batch.flatMap((song) => (song.categories ?? []).flat()),
  );
  if (labels.size) await lockCategoryNames(client);
  const named = await lookupCategoryNames(client, [...labels]);
  const taken = new Set(
    (
      await client.query<{ ref: string }>(
        "SELECT external_ref AS ref FROM songs WHERE external_ref=ANY($1)",
        [batch.map((song) => song.ref)],
      )
    ).rows.map((row) => row.ref),
  );
  const changes: unknown[] = [];
  const newCategories = new Map<string, string>();
  const resolve = (name: string, parentId: string | null) => {
    const match = named.get(name)!;
    const found = match.id ?? newCategories.get(match.key);
    if (found) return found;
    const id = newId("c");
    changes.push({ type: "category.create", id, data: { name, parentId } });
    newCategories.set(match.key, id);
    return id;
  };
  const fresh = batch.filter((song) => !taken.has(song.ref));
  for (const song of fresh) {
    const categoryIds = new Set<string>();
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
        artists: song.artists,
        aliases: song.aliases,
        groupId: song.group ? groupId(song.group) : null,
        note: song.note,
        categoryIds: [...categoryIds],
        externalRef: song.ref,
      },
    });
  }
  if (changes.length) await applyChanges(client, changes, actor);
  return fresh.length;
}

/**
 * 导入一份待确认的目录：新歌写成已审核。分类路径逐层按名字或别名找（忽略全角半角与大小写），
 * 已有的分类直接复用，保留上级。找不到才建在上一层下面。歌挂到路径上的每一层。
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
  let created = 0,
    existing = 0;
  for (let i = 0; i < claimed.songs.length; i += SONGS_PER_BATCH) {
    const batch = claimed.songs.slice(i, i + SONGS_PER_BATCH);
    try {
      const added = await catalogTransaction(pool, (client) =>
        importBatch(client, batch, actor),
      );
      created += added;
      existing += batch.length - added;
    } catch (error) {
      // 已写入的批次保留；目录回到待确认，再导入时它们算作已有
      await pool.query(
        "UPDATE import_catalogs SET status='pending',decided_at=NULL,decided_by=NULL,result=$2 WHERE id=$1::bigint",
        [id, JSON.stringify({ created, existing })],
      );
      throw error;
    }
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
