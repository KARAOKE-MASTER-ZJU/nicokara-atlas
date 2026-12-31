import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import type {
  CatalogArtist,
  CatalogCategory,
  CatalogChangeResult,
  CatalogSong,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import { transaction } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import {
  actorKey,
  canCurate,
  canManage,
  checkId,
  fail,
  isRecord,
  newId,
  parseArtistFields,
  parseCategoryFields,
  parseSongFields,
  parseVideoFields,
  requireEditor,
} from "./model.js";
import type { Entity } from "./model.js";
import * as repository from "./repository.js";
import { useQuota } from "./quota.js";
import { checkCategoryNames, lockCategoryNames } from "./category-names.js";
import { checkArtistNames, lockArtistNames } from "./artist-names.js";
import {
  clearPreferencesForMovedVideo,
  removeSongFavorites,
  removeVideoFavorites,
} from "@/modules/favorites/repository.js";
import {
  checkKeyChanges,
  keyAllows,
  checkKeyVideoReview,
  requireKeyAction,
} from "@/modules/keys/permissions.js";

type Snapshot = CatalogSong | CatalogVideo | CatalogCategory | CatalogArtist;
type Fields = Record<string, unknown>;

interface Context {
  audit: repository.AuditEntry[];
  client: PoolClient;
  actor: string;
  keyActor: Actor | undefined;
  // 可以整理曲库：排除、删除、改曲名演唱者、整理分类（见 canCurate）
  curator: boolean;
  // 可以写程序读来的资源信息（新建资源，改标题、时长、UP 主、优先级、可用）：
  // 收录流水线、后台任务和管理员
  collector: boolean;
}

/** 普通账号做了要受信任账号才能做的事 */
const curateDenied = (what: string) =>
  fail(403, "受信任账号才能" + what, "CURATE_FORBIDDEN");

// 普通账号不能改的歌曲字段：曲名与演唱者决定这是哪首歌，原唱翻唱分组把几首歌串起来
const curatedSongFields = ["title", "artists", "groupId"] as const;

// 资源上程序读来的信息：收录时从 B 站读标题、分 P 标题、时长、UP 主，失效检查刷新可用与优先级。
// 人只在管理员手里改（覆盖不到的情况），受信任账号也不改
const collectedVideoFields = [
  "title",
  "partTitle",
  "uploaderMid",
  "durationSec",
  "priority",
  "available",
] as const;
const collectorDenied = () =>
  fail(
    403,
    "资源的标题、时长、UP 主、优先级和可用状态由收录与失效检查写入，只有管理员可以手动改",
    "COLLECTED_FIELDS",
  );

/**
 * 新建记录的状态（docs/redesign.md §4）：审核只用来确认机器的判断，
 * 人新建的资源默认已审核、歌曲默认正常；机器收录（订阅扫描）明确传 unreviewed；直接建成已排除要能审核
 */
function initialStatus(
  context: Context,
  entity: "song" | "video",
  requested: unknown,
) {
  if (requested === undefined) return entity === "song" ? "active" : "reviewed";
  if (
    (requested === "rejected" || requested === "excluded") &&
    !context.curator
  )
    throw curateDenied("排除");
  return requested;
}

const prefixes = { song: "s", video: "v", category: "c", artist: "a" } as const;
const labels = {
  song: "歌曲",
  video: "资源",
  category: "分类",
  artist: "演唱者",
} as const;
const MAX_CHANGES = 1000;

async function checkCategories(
  { client }: Context,
  categoryIds: readonly string[],
) {
  if (!categoryIds.length) return;
  const found = await repository.existingCategories(client, categoryIds);
  for (const id of categoryIds)
    if (!found.has(id))
      throw fail(400, "分类不存在：" + id, "CATEGORY_MISSING");
}

/**
 * 设上级时检查：上级要存在，且不能是自己或自己的下级（分类是一棵树，不能成环）
 * @param id 要设上级的分类
 * @param parentId 新的上级；为空表示顶层
 */
async function checkParent(
  { client }: Context,
  id: string,
  parentId: string | null | undefined,
) {
  if (!parentId) return;
  if (parentId === id)
    throw fail(400, "分类不能是自己的上级", "CATEGORY_CYCLE");
  const chain = await repository.categoryChain(client, parentId);
  if (!chain.length)
    throw fail(400, "上级分类不存在：" + parentId, "CATEGORY_MISSING");
  if (chain.includes(id))
    throw fail(400, "不能把分类放到它自己的下级里", "CATEGORY_CYCLE");
}

async function checkSongExists({ client }: Context, id: string | null) {
  if (id && !(await repository.lockOne(client, "song", id)))
    throw fail(400, "歌曲不存在：" + id, "SONG_MISSING");
}

function translateUnique(error: unknown): never {
  const code = (error as { code?: string; constraint?: string }).code;
  if (code === "23505") {
    const constraint = (error as { constraint?: string }).constraint ?? "";
    if (constraint.startsWith("videos_bvid"))
      throw fail(409, "这个视频分 P 已经收录", "VIDEO_EXISTS");
    if (constraint.startsWith("songs_external_ref"))
      throw fail(409, "这个外部编号已经导入", "REF_EXISTS");
    throw fail(409, "记录已存在", "DUPLICATE");
  }
  throw error;
}

/** 新建一条记录并写日志。 */
async function create(
  context: Context,
  entity: Entity,
  id: string,
  fields: Fields,
) {
  const { client, actor } = context;
  const prefix = prefixes[entity] + "_";
  if (!id.startsWith(prefix))
    throw fail(400, labels[entity] + " ID 必须以 " + prefix + " 开头");
  if (await repository.readOne(client, entity, id))
    throw fail(409, "id 已被使用：" + id, "DUPLICATE");
  const { categoryIds, ...columns } = fields as Fields & {
    categoryIds?: string[];
  };
  const extra: Record<string, unknown> = {};
  if (entity === "song") {
    if (typeof columns.title !== "string") throw fail(400, "曲名不能为空");
    if (!context.curator && columns.groupId != null)
      throw curateDenied("设原唱翻唱分组");
    columns.status = initialStatus(context, "song", columns.status);
    extra.created_by = actor;
    if (columns.externalRef !== undefined) {
      extra.external_ref = columns.externalRef;
      delete columns.externalRef;
    }
    await checkCategories(context, categoryIds ?? []);
  } else if (entity === "video") {
    // 新建资源走收录接口（从 B 站读真实信息）
    if (!context.collector)
      throw fail(
        403,
        "资源要通过「添加资源」收录，不能直接新建",
        "COLLECTED_FIELDS",
      );
    if (typeof columns.bvid !== "string") throw fail(400, "BV 号不能为空");
    if (columns.cid == null) throw fail(400, "缺少分 P 编号 cid");
    if (typeof columns.title !== "string") throw fail(400, "视频标题不能为空");
    columns.status = initialStatus(context, "video", columns.status);
    columns.source ??= "manual";
    extra.created_by = actor;
    await checkSongExists(context, (columns.songId as string) ?? null);
  } else if (entity === "artist") {
    if (typeof columns.name !== "string") throw fail(400, "演唱者名不能为空");
  } else {
    if (typeof columns.name !== "string") throw fail(400, "分类名不能为空");
    await checkParent(context, id, columns.parentId as string | null);
    // 新建的排到那一层最后
    columns.position ??= await repository.endOfLevel(
      client,
      (columns.parentId as string | null | undefined) ?? null,
    );
  }
  try {
    await repository.insertOne(client, entity, id, columns, extra);
  } catch (error) {
    translateUnique(error);
  }
  if (entity === "song" && categoryIds?.length)
    await repository.replaceCategories(client, id, categoryIds);
  const after = (await repository.readOne(client, entity, id))!;
  context.audit.push({
    actor,
    action: "create",
    entity,
    id,
    before: null,
    after,
  });
  return after;
}

async function update(
  context: Context,
  entity: Entity,
  current: Snapshot,
  fields: Fields,
) {
  const { client, actor } = context;
  const { categoryIds, ...columns } = fields as Fields & {
    categoryIds?: string[];
  };
  if (entity === "category") {
    await checkParent(context, current.id, columns.parentId as string | null);
    // 换上级时排到新一层最后
    const parentId = columns.parentId as string | null | undefined;
    if (
      parentId !== undefined &&
      parentId !== (current as CatalogCategory).parentId &&
      columns.position === undefined
    )
      columns.position = await repository.endOfLevel(client, parentId);
  } else if (entity === "artist") {
    // 演唱者只有名字和别名，名字判重在整批写完后做
  } else if (entity === "song") {
    if (
      !context.curator &&
      curatedSongFields.some(
        (name) =>
          columns[name] !== undefined &&
          !isDeepStrictEqual(columns[name], (current as CatalogSong)[name]),
      )
    )
      throw curateDenied("改已有歌曲的曲名、演唱者和分组");
    if (categoryIds) await checkCategories(context, categoryIds);
  } else {
    if (
      !context.collector &&
      collectedVideoFields.some(
        (name) =>
          columns[name] !== undefined &&
          columns[name] !== (current as CatalogVideo)[name],
      )
    )
      throw collectorDenied();
    // 当前记录已由 lockExpected 锁定，只替换这次上报的模型。
    if (columns.vocalScores !== undefined)
      columns.vocalScores = {
        ...(current as CatalogVideo).vocalScores,
        ...(columns.vocalScores as CatalogVideo["vocalScores"]),
      };
    if (columns.songId !== undefined) {
      const newSongId = columns.songId as string | null;
      const oldSongId = (current as CatalogVideo).songId;
      await checkSongExists(context, newSongId);
      if (oldSongId && newSongId !== oldSongId)
        await clearPreferencesForMovedVideo(client, current.id, oldSongId);
    }
  }
  const extra: Record<string, unknown> = {};
  if (
    (entity === "song" || entity === "video") &&
    columns.status !== undefined
  ) {
    const previous = (current as CatalogSong | CatalogVideo).status;
    if (entity === "video" && context.keyActor && !context.curator) {
      checkKeyVideoReview(context.keyActor, previous, columns.status);
    } else if (previous !== columns.status && !context.curator) {
      // 普通账号可通过机器收录的资源，也可把待入库的转为未审核；排除和撤销排除须有整理权限。
      const approve =
        entity === "video" &&
        ((columns.status === "reviewed" &&
          ["pending", "unreviewed"].includes(previous)) ||
          (columns.status === "unreviewed" && previous === "pending"));
      if (!approve)
        throw curateDenied(entity === "song" ? "排除歌曲" : "排除资源");
    }
    if (entity === "video" && previous !== columns.status)
      extra.reviewed_by = actor;
  }
  // 没有业务变化时不刷新时间戳，否则曲库内容会在同一版本下改变。
  if (
    isDeepStrictEqual(current, { ...current, ...columns }) &&
    (!categoryIds ||
      isDeepStrictEqual(
        new Set(categoryIds),
        new Set((current as CatalogSong).categoryIds),
      ))
  )
    return current;
  try {
    await repository.updateOne(client, entity, current.id, columns, extra);
  } catch (error) {
    translateUnique(error);
  }
  if (entity === "song" && categoryIds)
    await repository.replaceCategories(client, current.id, categoryIds);
  // 排除资源时一并关闭它的报错、移除它的收藏。
  if (
    entity === "video" &&
    extra.reviewed_by &&
    columns.status === "rejected"
  ) {
    await repository.resolveReports(client, [current.id], actor);
    await removeVideoFavorites(client, current.id);
  }
  const after = (await repository.readOne(client, entity, current.id))!;
  context.audit.push({
    actor,
    action: "update",
    entity,
    id: current.id,
    before: current,
    after,
  });
  return after;
}

/** @returns 导入来的歌只隐藏，返回隐藏后的记录；其余删掉，返回 null */
async function remove(context: Context, entity: Entity, current: Snapshot) {
  const { client, actor } = context;
  let before: unknown = current;
  if (entity === "song") {
    // 资源是核心数据，不跟着歌删：全部取下，状态不变，各记一条日志
    for (const video of await repository.lockVideosOfSong(client, current.id))
      await update(context, "video", video, { songId: null });
    // 导入来的歌只隐藏：编号要留着，不然下次采集又会导入
    const { externalRef } = await repository.restorationData(
      client,
      entity,
      current.id,
    );
    if (externalRef) {
      await removeSongFavorites(client, current.id);
      return update(context, entity, current, { status: "excluded" });
    }
  } else if (entity === "artist") {
    await repository.deleteOne(client, entity, current.id);
  } else if (entity === "category") {
    const [root, ...descendants] = await repository.categorySubtree(
      client,
      current.id,
    );
    before = {
      ...current,
      usage: { songIds: root?.songIds ?? [], descendants },
    };
    // 下级一并删除，歌曲上的挂载随外键删除
    await repository.deleteCategories(client, [
      current.id,
      ...descendants.map((item) => item.id),
    ]);
  }
  if (entity === "song" || entity === "video") {
    before = {
      ...current,
      ...(await repository.restorationData(client, entity, current.id)),
    };
    await repository.deleteOne(client, entity, current.id);
  }
  context.audit.push({
    actor,
    action: "delete",
    entity,
    id: current.id,
    before,
    after: null,
  });
  return null;
}

/** 锁定记录并核对乐观锁标记 */
async function lockExpected(
  context: Context,
  entity: Entity,
  id: string,
  expected: unknown,
) {
  const current = await repository.lockOne(context.client, entity, id);
  if (!current) throw fail(404, "记录不存在：" + id, "NOT_FOUND");
  if (expected !== undefined && expected !== current.updatedAt)
    throw Object.assign(
      fail(409, "这条记录已被别人修改，请刷新后重试", "STALE"),
      {
        entity,
        id,
      },
    );
  return current;
}

const parsers = {
  song: parseSongFields,
  video: parseVideoFields,
  category: parseCategoryFields,
  artist: parseArtistFields,
};

/** 一层分类的顺序，记在 reorder 日志的 before / after 里 */
interface LevelOrder {
  parentId: string | null;
  positions: repository.CategoryPosition[];
}
/** 写入一层的新位置并记一条日志；没有变化时什么也不做 */
async function writeLevel(
  context: Context,
  parentId: string | null,
  before: repository.CategoryPosition[],
  after: repository.CategoryPosition[],
) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const { client, actor } = context;
  await repository.setPositions(client, after);
  context.audit.push({
    actor,
    action: "reorder",
    entity: "category",
    id: parentId ?? "",
    before: { parentId, positions: before } satisfies LevelOrder,
    after: { parentId, positions: after } satisfies LevelOrder,
  });
}

/**
 * 调整一层分类的顺序（category.reorder）：ids 按给出的顺序排在最前，
 * 这一层其余的分类按原来的顺序排在后面，整层重新编号。只调顺序，不换上级
 */
async function reorder(context: Context, change: Record<string, unknown>) {
  const { client } = context;
  const parentId =
    change.parentId === null ? null : checkId(change.parentId, "上级分类");
  if (!Array.isArray(change.ids) || !change.ids.length)
    throw fail(400, "请给出这一层分类的顺序");
  if (change.ids.length > MAX_CHANGES)
    throw fail(400, `一层最多 ${MAX_CHANGES} 个分类`);
  const ids = change.ids.map((id) => checkId(id, "分类"));
  if (new Set(ids).size !== ids.length) throw fail(400, "顺序里有重复的分类");
  if (parentId && !(await repository.lockOne(client, "category", parentId)))
    throw fail(400, "上级分类不存在：" + parentId, "CATEGORY_MISSING");
  const level = await repository.lockLevel(client, parentId);
  const present = new Set(level.map((item) => item.id));
  for (const id of ids)
    if (!present.has(id))
      throw fail(400, "分类不在这一层：" + id, "CATEGORY_LEVEL");
  const listed = new Set(ids);
  const after = [
    ...ids,
    ...level.map((item) => item.id).filter((id) => !listed.has(id)),
  ].map((id, position) => ({ id, position }));
  await writeLevel(context, parentId, level, after);
}

async function applyOne(context: Context, change: unknown, collected: boolean) {
  if (!isRecord(change) || typeof change.type !== "string")
    throw fail(400, "修改格式不正确");
  if (change.type.startsWith("category.") && !context.curator)
    throw curateDenied("整理分类");
  if (change.type.startsWith("artist.") && !context.curator)
    throw curateDenied("整理演唱者");
  if (change.type === "category.reorder") {
    await reorder(context, change);
    return undefined;
  }
  const [entity, verb] = change.type.split(".") as [Entity, string];
  if (!Object.hasOwn(parsers, entity))
    throw fail(400, "不支持的修改：" + change.type);
  if (
    entity === "video" &&
    isRecord(change.data) &&
    "vocalScores" in change.data &&
    (verb !== "update" || !context.keyActor)
  )
    throw fail(403, "只有人声检测 Key 可以写入人声分数", "KEY_REQUIRED");
  if (
    entity === "video" &&
    isRecord(change.data) &&
    "season" in change.data &&
    !collected
  )
    throw fail(400, "合集信息由收录从 B 站读取，不能修改");
  if (verb === "create") {
    const id =
      change.id === undefined ? newId(prefixes[entity]) : checkId(change.id);
    return create(context, entity, id, parsers[entity](change.data));
  }
  const id = checkId(change.id);
  if (verb === "update") {
    const fields = parsers[entity](change.data);
    if (entity === "video") {
      if ("bvid" in fields || "cid" in fields || "source" in fields)
        throw fail(400, "资源的 BV 号、cid 和来源不能修改");
      if ("page" in fields && !collected)
        throw fail(400, "分 P 序号由收录和失效检查更新");
    }
    if (entity === "song" && "externalRef" in fields)
      throw fail(400, "歌曲的外部编号不能修改");
    const current = await lockExpected(context, entity, id, change.expected);
    return update(context, entity, current, fields);
  }
  if (verb === "delete") {
    if (!context.curator) throw curateDenied("删除");
    const current = await lockExpected(context, entity, id, change.expected);
    return remove(context, entity, current);
  }
  throw fail(400, "不支持的修改：" + change.type);
}

/**
 * 被排除的歌不在曲库里显示，它上面不能挂着显示中的资源：
 * 排除歌曲前要先把资源移走；资源也不能关联到、或在撤销排除时落回已排除的歌上。
 * 整批执行完再检查，所以同一批里先移资源再排除是可以的
 * @param ids 这批修改涉及的歌曲与资源
 */
async function checkExcludedSongs(client: PoolClient, ids: readonly string[]) {
  const found = await client.query<{ song: string; video: string }>(
    `SELECT s.title AS song, v.title AS video FROM videos v
      JOIN songs s ON s.id=v.song_id
      WHERE v.status<>'rejected' AND s.status='excluded'
        AND (v.id=ANY($1) OR s.id=ANY($1))
      LIMIT 1`,
    [ids],
  );
  const row = found.rows[0];
  if (row)
    throw fail(
      409,
      `歌曲「${row.song}」已排除，资源「${row.video}」不能挂在它上面；先把资源移到别的歌上`,
      "SONG_EXCLUDED",
    );
}

function isArtistChange(change: unknown) {
  return (
    isRecord(change) &&
    typeof change.type === "string" &&
    change.type.startsWith("artist.")
  );
}

function isCategoryChange(change: unknown) {
  return (
    isRecord(change) &&
    typeof change.type === "string" &&
    change.type.startsWith("category.")
  );
}

/**
 * 在一个事务里依次执行一批修改，任何一条失败则整批不生效。
 * @param db 连接池，或调用方已开启事务的连接（企划导入用同一事务查分类并写入）
 * @param changes 修改列表，格式见 CatalogChange
 * @param actor 当前登录账号
 */
export async function applyChanges(
  db: Pick<Pool, "connect"> | PoolClient,
  changes: unknown,
  actor: Actor,
  // 收录或失效检查刚从 B 站确认的资源信息，可以据此更新分 P 序号
  { collected = false }: { collected?: boolean } = {},
): Promise<CatalogChangeResult> {
  const key = requireEditor(actor);
  if (!Array.isArray(changes) || !changes.length)
    throw fail(400, "没有要保存的修改");
  if (changes.length > MAX_CHANGES)
    throw fail(400, `一次最多保存 ${MAX_CHANGES} 条修改`);
  // collected 只由收录或失效检查传入，changes 由流水线从视频详情生成。
  if (collected) requireKeyAction(actor, "submitVideos");
  else checkKeyChanges(actor, changes);
  // 收录不占改动额度：每次最多几个视频，还要等 B 站限速，本来就刷不快；
  // 额度留给之后的挂歌和编辑
  if (!collected) useQuota(actor, changes.length);
  const write = async (client: PoolClient) => {
    // 分类移动和删除也会先锁行，统一先拿表锁，避免和改名、导入互相等待。
    if (changes.some(isCategoryChange)) await lockCategoryNames(client);
    if (changes.some(isArtistChange)) await lockArtistNames(client);
    const categoryEdits = new Map<string, number>();
    const artistEdits = new Map<string, number>();
    const context: Context = {
      audit: [],
      client,
      actor: key,
      keyActor: actor.kind === "key" ? actor : undefined,
      // 「整理曲库」Key 只在曲库写入里按受信任账号对待（canCurate 本身不变）；
      // 删除、分类、程序读来的资源字段和人声分数仍被 checkKeyChanges 按字段挡住
      curator:
        canCurate(actor) ||
        (actor.kind === "key" && keyAllows(actor, "curateCatalog")),
      collector: collected || actor.kind === "system" || canManage(actor),
    };
    const records = [];
    for (const [index, change] of changes.entries()) {
      try {
        const result = await applyOne(context, change, collected);
        // 调顺序不对应单条记录
        if (result === undefined) continue;
        if (result && "parentId" in result && isCategoryChange(change))
          if ("name" in change.data || "aliases" in change.data)
            categoryEdits.set(result.id, index);
        if (result && isArtistChange(change) && "name" in change.data)
          artistEdits.set(result.id, index);
        if (!result) {
          records.push({ id: String(change.id), updatedAt: null });
        } else if (
          !keyAllows(actor, "readFullCatalog") &&
          "status" in result &&
          ["pending", "rejected", "excluded"].includes(result.status)
        ) {
          records.push({ id: result.id, updatedAt: result.updatedAt });
        } else {
          // 合集信息只在全量曲库和审核队列里给，写入回执不带（网页会把回执并进本地缓存）
          if ("bvid" in result && "season" in result) {
            const { season: _season, ...rest } = result;
            records.push(rest);
          } else records.push(result);
        }
      } catch (error) {
        throw Object.assign(error as Error, { index });
      }
    }
    await checkCategoryNames(client, categoryEdits);
    await checkArtistNames(client, artistEdits);
    await checkExcludedSongs(
      client,
      records.map((record) => record.id),
    );
    await repository.writeAudits(client, context.audit);
    return { version: await repository.currentVersion(client), records };
  };
  return "release" in db ? write(db) : repository.catalogTransaction(db, write);
}

/**
 * 以登录账号记录报错，保留资源当前的审核状态。
 * @param pool 数据库连接池
 * @param input { videoId, kind, note }
 * @param actor 提交报错的账号
 */
export async function reportVideo(
  pool: Pick<Pool, "connect">,
  input: unknown,
  actor: Actor,
) {
  if (!isRecord(input)) throw fail(400, "报错格式不正确");
  const videoId = checkId(input.videoId, "资源");
  const kinds = ["wrong_song", "dead_link", "wrong_vocal", "other"];
  if (!kinds.includes(input.kind as string)) throw fail(400, "请选择报错类型");
  const note = input.note === undefined ? "" : input.note;
  if (typeof note !== "string" || note.length > 500)
    throw fail(400, "说明最多 500 字");
  await transaction(pool, async (client) => {
    if (!(await repository.lockOne(client, "video", videoId)))
      throw fail(404, "资源不存在", "NOT_FOUND");
    await repository.insertReport(client, {
      videoId,
      kind: input.kind as string,
      note: note.trim(),
      reporter: actorKey(actor),
    });
  });
  return { reported: true };
}

/**
 * 关闭所选资源的所有未处理报错，保留资源的审核状态。
 * @param input { videoIds }
 * @param actor 有整理权限的登录账号
 */
export async function resolveVideoReports(
  pool: Pick<Pool, "connect">,
  input: unknown,
  actor: Actor,
) {
  requireEditor(actor);
  if (!canCurate(actor)) throw curateDenied("处理报错");
  if (
    !isRecord(input) ||
    !Array.isArray(input.videoIds) ||
    !input.videoIds.length
  )
    throw fail(400, "请选择要处理的资源");
  if (input.videoIds.length > MAX_CHANGES)
    throw fail(400, `一次最多处理 ${MAX_CHANGES} 个资源`);
  useQuota(actor, input.videoIds.length);
  const ids = input.videoIds.map((id) => checkId(id, "资源"));
  const closed = await transaction(pool, (client) =>
    repository.resolveReports(client, ids, actorKey(actor)),
  );
  return { closed };
}
