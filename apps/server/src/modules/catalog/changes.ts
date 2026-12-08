import type { Pool, PoolClient } from "pg";
import { addExclusiveVideoTag } from "@atlas/shared/rules/tag-rules";
import type {
  CatalogChangeResult,
  CatalogSong,
  CatalogTag,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import { transaction } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import {
  actorKey,
  canReview,
  checkId,
  fail,
  isRecord,
  newId,
  parseSongFields,
  parseTagFields,
  parseVideoFields,
  requireEditor,
} from "./model.js";
import type { Entity } from "./model.js";
import * as repository from "./repository.js";
import { useQuota } from "./quota.js";

type Snapshot = CatalogSong | CatalogVideo | CatalogTag;
// 标签删除时一并记下挂载关系，撤回时恢复
type TagSnapshot = CatalogTag & {
  usage?: { songIds: string[]; videoIds: string[] };
};
type Fields = Record<string, unknown>;

interface Context {
  client: PoolClient;
  actor: string;
  // 可以审核：改审核状态、排除（见 canReview）
  reviewer: boolean;
  // 收录流水线：人手动添加了待入库的资源，放行（待入库 → 已审核）不要求管理员
  releasePending?: boolean;
}

const reviewDenied = () =>
  fail(403, "这个账号不能审核或排除", "REVIEW_FORBIDDEN");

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
    !context.reviewer
  )
    throw reviewDenied();
  return requested;
}

const prefixes = { song: "s", video: "v", tag: "t" } as const;
const MAX_CHANGES = 1000;

/** 记录与快照中可比较的业务字段（不含 updatedAt） */
function same(a: Snapshot, b: Snapshot) {
  const strip = ({ updatedAt: _, ...rest }: Snapshot) => rest;
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

async function checkTags(
  { client }: Context,
  scope: "song" | "video",
  tagIds: readonly string[],
) {
  if (!tagIds.length) return;
  const scopes = await repository.tagScopesOf(client, tagIds);
  for (const id of tagIds) {
    if (!scopes.has(id)) throw fail(400, "标签不存在：" + id, "TAG_MISSING");
    if (scopes.get(id) !== scope)
      throw fail(400, "标签不能用在这里：" + id, "TAG_SCOPE");
  }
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
    if (constraint.startsWith("tags_uploader"))
      throw fail(409, "这个 UP 主已有标签", "UPLOADER_TAG_EXISTS");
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
  if (await repository.readOne(client, entity, id))
    throw fail(409, "id 已被使用：" + id, "DUPLICATE");
  const { tagIds, usage, ...columns } = fields as Fields & {
    tagIds?: string[];
    usage?: TagSnapshot["usage"];
  };
  const extra: Record<string, unknown> = {};
  if (entity === "song") {
    if (typeof columns.title !== "string") throw fail(400, "曲名不能为空");
    columns.status = initialStatus(context, "song", columns.status);
    extra.created_by = actor;
    if (columns.externalRef !== undefined) {
      extra.external_ref = columns.externalRef;
      delete columns.externalRef;
    }
    await checkTags(context, "song", tagIds ?? []);
  } else if (entity === "video") {
    if (typeof columns.bvid !== "string") throw fail(400, "BV 号不能为空");
    if (typeof columns.title !== "string") throw fail(400, "视频标题不能为空");
    columns.status = initialStatus(context, "video", columns.status);
    columns.source ??= "manual";
    extra.created_by = actor;
    await checkSongExists(context, (columns.songId as string) ?? null);
    await checkTags(context, "video", tagIds ?? []);
  } else {
    if (typeof columns.name !== "string") throw fail(400, "标签名不能为空");
    if (!columns.scope) throw fail(400, "标签范围不能为空");
    columns.kind ??= "custom";
  }
  try {
    await repository.insertOne(client, entity, id, columns, extra);
  } catch (error) {
    translateUnique(error);
  }
  if (entity !== "tag" && tagIds?.length)
    await repository.replaceTags(client, entity, id, tagIds);
  if (entity === "tag" && usage)
    await repository.restoreTagUsage(client, id, usage);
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
  const { tagIds, ...columns } = fields as Fields & { tagIds?: string[] };
  if (entity === "tag") {
    const tag = current as CatalogTag;
    if (columns.scope !== undefined && columns.scope !== tag.scope) {
      const usage = await repository.tagUsage(client, tag.id);
      if (usage.songIds.length || usage.videoIds.length)
        throw fail(409, "标签正在使用，不能改范围", "TAG_IN_USE");
    }
  } else {
    if (tagIds) await checkTags(context, entity, tagIds);
    if (entity === "video" && columns.songId !== undefined)
      await checkSongExists(context, columns.songId as string | null);
  }
  const extra: Record<string, unknown> = {};
  if (
    entity !== "tag" &&
    columns.status !== undefined &&
    columns.status !== (current as CatalogSong | CatalogVideo).status
  ) {
    // 待入库的资源被人手动添加同一链接，等于人确认过是卡拉 OK，收录流水线可以放行；
    // 其余状态的改动（审核、排除）要能审核
    const release =
      context.releasePending &&
      (current as CatalogVideo).status === "pending" &&
      columns.status === "reviewed";
    if (!context.reviewer && !release) throw reviewDenied();
    if (entity === "video") extra.reviewed_by = actor;
  }
  try {
    await repository.updateOne(client, entity, current.id, columns, extra);
  } catch (error) {
    translateUnique(error);
  }
  if (entity !== "tag" && tagIds)
    await repository.replaceTags(client, entity, current.id, tagIds);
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
  let before: Snapshot | TagSnapshot = current;
  if (entity === "song") {
    // 资源是核心数据，歌曲下还有资源时必须先显式移走或删除，保证每条资源的历史完整
    if ((await repository.videosOfSong(client, current.id)).length)
      throw fail(409, "歌曲下还有资源，请先移走或删除", "SONG_HAS_VIDEOS");
  } else if (entity === "tag") {
    before = {
      ...current,
      usage: await repository.tagUsage(client, current.id),
    };
  }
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
  tag: parseTagFields,
};

async function applyOne(context: Context, change: unknown) {
  if (!isRecord(change) || typeof change.type !== "string")
    throw fail(400, "修改格式不正确");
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
    if (
      entity === "video" &&
      ("bvid" in fields || "page" in fields || "source" in fields)
    )
      throw fail(400, "资源的 BV 号、分 P 和来源不能修改");
    if (entity === "song" && "externalRef" in fields)
      throw fail(400, "歌曲的外部编号不能修改");
    const current = await lockExpected(context, entity, id, change.expected);
    return update(context, entity, current, fields);
  }
  if (verb === "delete") {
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
  { releasePending = false }: { releasePending?: boolean } = {},
): Promise<CatalogChangeResult> {
  const key = requireEditor(actor);
  if (!Array.isArray(changes) || !changes.length)
    throw fail(400, "没有要保存的修改");
  if (changes.length > MAX_CHANGES)
    throw fail(400, `一次最多保存 ${MAX_CHANGES} 条修改`);
  useQuota(actor, changes.length);
  return transaction(pool, async (client) => {
    const context = {
      client,
      actor: key,
      reviewer: canReview(actor),
      releasePending,
    };
    const records = [];
    for (const [index, change] of changes.entries()) {
      try {
        const result = await applyOne(context, change);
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
 * 把一条资源的人声标签换成 tagId，别的标签不动。锁住这行后在当前标签上改，和别人同时改其他标签也不会互相覆盖
 * @param pool 数据库连接池
 * @param videoId 资源 id
 * @param tagId 人声标签（由调用方核对）
 * @param actor 操作者
 */
export async function setVideoVocalTag(
  pool: Pick<Pool, "connect">,
  videoId: string,
  tagId: string,
  actor: Actor,
) {
  const key = requireEditor(actor);
  useQuota(actor, 1);
  return transaction(pool, async (client) => {
    const context = { client, actor: key, reviewer: canReview(actor) };
    const current = (await lockExpected(
      context,
      "video",
      videoId,
      undefined,
    )) as CatalogVideo;
    const after = await update(context, "video", current, {
      tagIds: addExclusiveVideoTag(current.tagIds, tagId),
    });
    return { videoId, tagIds: (after as CatalogVideo).tagIds };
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
  const kinds = ["wrong_song", "dead_link", "wrong_tag", "other"];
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
  if (!canReview(actor))
    throw fail(403, "这个账号不能处理报错", "REVIEW_FORBIDDEN");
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
  if (typeof auditId !== "string" || !/^[1-9]\d{0,18}$/.test(auditId))
    throw fail(400, "操作编号不正确");
  return transaction(pool, async (client) => {
    const context = { client, actor: key, reviewer: canReview(actor) };
    const entry = await repository.lockAudit(client, auditId);
    if (!entry) throw fail(404, "操作不存在", "NOT_FOUND");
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
  if (entity === "tag") return fields;
  const tagIds = (fields.tagIds as string[]) ?? [];
  const scopes = await repository.tagScopesOf(context.client, tagIds);
  const kept: Fields = {
    ...fields,
    tagIds: tagIds.filter((id) => scopes.has(id)),
  };
  if (
    entity === "video" &&
    typeof kept.songId === "string" &&
    !(await repository.readOne(context.client, "song", kept.songId))
  )
    kept.songId = null;
  return kept;
}
