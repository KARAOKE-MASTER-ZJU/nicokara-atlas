import type { Pool, PoolClient } from "pg";
import type {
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
  parseCategoryFields,
  parseSongFields,
  parseVideoFields,
  requireEditor,
} from "./model.js";
import type { Entity } from "./model.js";
import * as repository from "./repository.js";
import { useQuota } from "./quota.js";
import { clearPreferencesForMovedVideo } from "@/modules/favorites/repository.js";
import { checkKeyChanges } from "@/modules/keys/permissions.js";

type Snapshot = CatalogSong | CatalogVideo | CatalogCategory;
// 删除分类会连同整棵子树一起删：操作日志里记下挂在哪些歌上，以及每个下级和它挂的歌，
// 撤回这一条就恢复整棵子树（下级不单独记日志，也不需要单独撤回）
type CategoryUsage = {
  songIds: string[];
  descendants?: repository.SubtreeCategory[];
};
type CategorySnapshot = CatalogCategory & { usage?: CategoryUsage };
type Fields = Record<string, unknown>;

interface Context {
  client: PoolClient;
  actor: string;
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
const curatedSongFields = ["title", "artist", "groupId"] as const;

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

const prefixes = { song: "s", video: "v", category: "c" } as const;
const MAX_CHANGES = 1000;

/** 记录与快照中可比较的业务字段（不含 updatedAt） */
function same(a: Snapshot, b: Snapshot) {
  const strip = ({ updatedAt: _, ...rest }: Snapshot) => rest;
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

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

/**
 * 新建一条记录并写日志
 * @param action 日志里的动作；撤回删除时为 revert
 */
async function create(
  context: Context,
  entity: Entity,
  id: string,
  fields: Fields,
  action: "create" | "revert" = "create",
  reverts: string | null = null,
) {
  const { client, actor } = context;
  if (entity !== "category" && !id.startsWith(prefixes[entity] + "_"))
    throw fail(
      400,
      (entity === "song" ? "歌曲 ID 必须以 s_" : "资源 ID 必须以 v_") + " 开头",
    );
  if (await repository.readOne(client, entity, id))
    throw fail(409, "id 已被使用：" + id, "DUPLICATE");
  const { categoryIds, usage, ...columns } = fields as Fields & {
    categoryIds?: string[];
    usage?: CategoryUsage;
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
    // 新建资源走收录接口（从 B 站读真实信息）；撤回删除时照原样恢复
    if (!context.collector && action === "create")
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
  } else {
    if (typeof columns.name !== "string") throw fail(400, "分类名不能为空");
    await checkParent(context, id, columns.parentId as string | null);
    // 新建的排到那一层最后；撤回删除时用日志里原来的位置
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
  if (entity === "category" && usage)
    await repository.restoreCategoryUsage(client, id, usage);
  const after = (await repository.readOne(client, entity, id))!;
  await repository.writeAudit(client, {
    actor,
    action,
    entity,
    id,
    before: null,
    after,
    reverts,
  });
  return after;
}

async function update(
  context: Context,
  entity: Entity,
  current: Snapshot,
  fields: Fields,
  action: "update" | "revert" = "update",
  reverts: string | null = null,
) {
  const { client, actor } = context;
  const { categoryIds, ...columns } = fields as Fields & {
    categoryIds?: string[];
  };
  if (entity === "category") {
    await checkParent(context, current.id, columns.parentId as string | null);
    // 换上级时排到新一层最后；撤回时用日志里原来的位置
    const parentId = columns.parentId as string | null | undefined;
    if (
      parentId !== undefined &&
      parentId !== (current as CatalogCategory).parentId &&
      columns.position === undefined
    )
      columns.position = await repository.endOfLevel(client, parentId);
  } else if (entity === "song") {
    if (
      !context.curator &&
      curatedSongFields.some(
        (name) =>
          columns[name] !== undefined &&
          columns[name] !== (current as CatalogSong)[name],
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
    entity !== "category" &&
    columns.status !== undefined &&
    columns.status !== (current as CatalogSong | CatalogVideo).status
  ) {
    // 机器收录的资源（待入库、未审核）谁都可以标为通过（人手动添加待入库的同一链接也算）；
    // 排除、撤销排除和其余状态改动要能整理
    const approve =
      entity === "video" &&
      columns.status === "reviewed" &&
      ["pending", "unreviewed"].includes((current as CatalogVideo).status);
    if (!context.curator && !approve)
      throw curateDenied(entity === "song" ? "排除歌曲" : "排除资源");
    if (entity === "video") extra.reviewed_by = actor;
  }
  try {
    await repository.updateOne(client, entity, current.id, columns, extra);
  } catch (error) {
    translateUnique(error);
  }
  if (entity === "song" && categoryIds)
    await repository.replaceCategories(client, current.id, categoryIds);
  // 资源被排除后不再显示，它上面未处理的报错随之算作已解决
  if (entity === "video" && extra.reviewed_by && columns.status === "rejected")
    await repository.resolveReports(client, [current.id], "resolved", actor);
  const after = (await repository.readOne(client, entity, current.id))!;
  if (action === "update" && same(after, current)) return after;
  await repository.writeAudit(client, {
    actor,
    action,
    entity,
    id: current.id,
    before: current,
    after,
    reverts,
  });
  return after;
}

async function remove(
  context: Context,
  entity: Entity,
  current: Snapshot,
  action: "delete" | "revert" = "delete",
  reverts: string | null = null,
) {
  const { client, actor } = context;
  let before: Snapshot | CategorySnapshot = current;
  if (entity === "song") {
    // 资源是核心数据，歌曲下还有资源时必须先显式移走或删除，保证每条资源的历史完整
    if ((await repository.videosOfSong(client, current.id)).length)
      throw fail(409, "歌曲下还有资源，请先移走或删除", "SONG_HAS_VIDEOS");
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
  if (entity !== "category")
    await repository.deleteOne(client, entity, current.id);
  await repository.writeAudit(client, {
    actor,
    action,
    entity,
    id: current.id,
    before,
    after: null,
    reverts,
  });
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
};

/** 一层分类的顺序，记在 reorder 日志的 before / after 里 */
interface LevelOrder {
  parentId: string | null;
  positions: repository.CategoryPosition[];
}
const isLevelOrder = (value: unknown): value is LevelOrder =>
  isRecord(value) && Array.isArray(value.positions);

/** 写入一层的新位置并记一条日志；没有变化时什么也不做 */
async function writeLevel(
  { client, actor }: Context,
  parentId: string | null,
  before: repository.CategoryPosition[],
  after: repository.CategoryPosition[],
  action: "reorder" | "revert",
  reverts: string | null = null,
) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await repository.setPositions(client, after);
  await repository.writeAudit(client, {
    actor,
    action,
    entity: "category",
    id: parentId ?? "",
    before: { parentId, positions: before } satisfies LevelOrder,
    after: { parentId, positions: after } satisfies LevelOrder,
    reverts,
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
  await writeLevel(context, parentId, level, after, "reorder");
}

/**
 * 撤回一次调顺序：这一层里仍在的分类回到原来的位置。
 * 只要求这些分类的位置之后没再变过；之后移进来的分类留在原处
 */
async function revertLevel(
  context: Context,
  entry: { before: LevelOrder; after: LevelOrder },
  auditId: string,
) {
  const { parentId } = entry.after;
  const level = await repository.lockLevel(context.client, parentId);
  const expected = new Map(
    entry.after.positions.map((item) => [item.id, item.position]),
  );
  const restore = new Map(
    entry.before.positions.map((item) => [item.id, item.position]),
  );
  if (
    level.some(
      (item) =>
        expected.has(item.id) && expected.get(item.id) !== item.position,
    )
  )
    throw fail(409, "这一层的顺序之后又改过，请先撤回更新的操作", "STALE");
  const after = level.map((item) => ({
    id: item.id,
    position: restore.get(item.id) ?? item.position,
  }));
  await writeLevel(context, parentId, level, after, "revert", auditId);
}

async function applyOne(context: Context, change: unknown, collected: boolean) {
  if (!isRecord(change) || typeof change.type !== "string")
    throw fail(400, "修改格式不正确");
  if (change.type.startsWith("category.") && !context.curator)
    throw curateDenied("整理分类");
  if (change.type === "category.reorder") {
    await reorder(context, change);
    return undefined;
  }
  const [entity, verb] = change.type.split(".") as [Entity, string];
  if (!Object.hasOwn(parsers, entity))
    throw fail(400, "不支持的修改：" + change.type);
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
    await remove(context, entity, current);
    return null;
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

/**
 * 在一个事务里依次执行一批修改；任何一条失败则整批不生效
 * @param pool 数据库连接池
 * @param changes 修改列表，格式见 CatalogChange
 * @param actor 当前登录账号
 */
export async function applyChanges(
  pool: Pick<Pool, "connect">,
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
  checkKeyChanges(actor, changes);
  useQuota(actor, changes.length);
  return transaction(pool, async (client) => {
    const context = {
      client,
      actor: key,
      curator: canCurate(actor),
      collector: collected || actor.kind === "system" || canManage(actor),
    };
    const records = [];
    for (const [index, change] of changes.entries()) {
      try {
        const result = await applyOne(context, change, collected);
        // 调顺序不对应单条记录
        if (result === undefined) continue;
        records.push({
          id: result?.id ?? String((change as { id?: unknown }).id),
          updatedAt: result?.updatedAt ?? null,
        });
      } catch (error) {
        throw Object.assign(error as Error, { index });
      }
    }
    await checkExcludedSongs(
      client,
      records.map((record) => record.id),
    );
    return { version: await repository.currentVersion(client), records };
  });
}

/**
 * 报错：记一条报错（未登录也可以）。报错与审核状态无关，不改动资源
 * @param pool 数据库连接池
 * @param input { videoId, kind, note }
 * @param actor 当前登录账号；未登录为 null
 */
export async function reportVideo(
  pool: Pick<Pool, "connect">,
  input: unknown,
  actor: Actor | null,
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
      reporter: actor ? actorKey(actor) : "guest",
    });
  });
  return { reported: true };
}

/**
 * 处理报错：把这些资源上未处理的报错标为已解决（改正了）或忽略（报错不成立）
 * @param input { videoIds, resolution: "resolved" | "ignored" }
 * @param actor 当前登录账号，须为管理员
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
  if (input.resolution !== "resolved" && input.resolution !== "ignored")
    throw fail(400, "处理结果只能是已解决或忽略");
  useQuota(actor, input.videoIds.length);
  const ids = input.videoIds.map((id) => checkId(id, "资源"));
  const resolution = input.resolution;
  const closed = await transaction(pool, (client) =>
    repository.resolveReports(client, ids, resolution, actorKey(actor)),
  );
  return { closed };
}

/**
 * 撤回一条操作：要求这条记录在那次操作之后没有再被修改
 * @param pool 数据库连接池
 * @param auditId 操作日志编号
 * @param actor 当前登录账号
 */
export async function revertChange(
  pool: Pick<Pool, "connect">,
  auditId: unknown,
  actor: Actor,
): Promise<CatalogChangeResult> {
  const key = requireEditor(actor);
  if (!canManage(actor))
    throw fail(403, "只有管理员可以撤回操作", "REVIEW_FORBIDDEN");
  if (typeof auditId !== "string" || !/^[1-9]\d{0,18}$/.test(auditId))
    throw fail(400, "操作编号不正确");
  return transaction(pool, async (client) => {
    const context = { client, actor: key, curator: true, collector: true };
    const entry = await repository.lockAudit(client, auditId);
    if (!entry) throw fail(404, "操作不存在", "NOT_FOUND");
    if (isLevelOrder(entry.before) && isLevelOrder(entry.after)) {
      await revertLevel(
        context,
        { before: entry.before, after: entry.after },
        auditId,
      );
      return { version: await repository.currentVersion(client), records: [] };
    }
    const { entity, entity_id: id } = entry;
    const current = await repository.lockOne(client, entity, id);
    const after = entry.after as Snapshot | null;
    const unchanged = after
      ? current?.updatedAt === after.updatedAt
      : current === null;
    if (!unchanged)
      throw fail(409, "这条记录之后又被修改过，请先撤回更新的操作", "STALE");
    const before = entry.before as (Snapshot & Fields) | null;
    let result: Snapshot | null = null;
    if (!before) await remove(context, entity, current!, "revert", auditId);
    else {
      const { id: _, updatedAt: __, ...fields } = before;
      result = current
        ? await update(context, entity, current, fields, "revert", auditId)
        : await create(
            context,
            entity,
            id,
            await restorable(context, entity, fields),
            "revert",
            auditId,
          );
    }
    return {
      version: await repository.currentVersion(client),
      records: [{ id, updatedAt: result?.updatedAt ?? null }],
    };
  });
}

/** 恢复删除的记录时，丢掉已不存在的关联，避免整条撤回失败 */
async function restorable(context: Context, entity: Entity, fields: Fields) {
  const { client } = context;
  if (entity === "category") {
    const parentId = fields.parentId as string | null;
    return parentId && !(await repository.readOne(client, "category", parentId))
      ? { ...fields, parentId: null, position: undefined }
      : fields;
  }
  if (entity === "song") {
    const categoryIds = (fields.categoryIds as string[]) ?? [];
    const found = await repository.existingCategories(client, categoryIds);
    return {
      ...fields,
      categoryIds: categoryIds.filter((id) => found.has(id)),
    };
  }
  const kept: Fields = { ...fields };
  if (
    entity === "video" &&
    typeof kept.songId === "string" &&
    !(await repository.readOne(context.client, "song", kept.songId))
  )
    kept.songId = null;
  return kept;
}
