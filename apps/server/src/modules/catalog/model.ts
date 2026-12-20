import { randomBytes } from "node:crypto";
import {
  bvidPattern,
  songStatuses,
  videoStatuses,
  vocals,
} from "@atlas/shared/rules/catalog";
import type {
  SongStatus,
  VideoStatus,
  Vocal,
  VocalScore,
  VocalScores,
  SongFields,
  CategoryFields,
  ArtistFields,
  VideoFields,
  VideoSeason,
} from "@atlas/shared/rules/catalog";
import type { Actor } from "@/modules/accounts/model.js";

export type Entity = "song" | "video" | "category" | "artist";

/**
 * 构造带状态码与错误码的异常
 * @param status HTTP 状态码
 * @param message 返回给客户端的提示
 * @param code 机器可读的错误码
 */
export const fail = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/** 登录账号统一记为 user:<id>，后台任务和 API Key 分别用 system 和 key 前缀。 */
export const actorKey = (actor: Actor) =>
  (actor.kind || "user") + ":" + actor.id;

/**
 * 确认操作者可以编辑曲库，并返回日志里使用的操作者标识
 * 普通账号须绑定 B 站。Key 的操作范围由 checkKeyChanges 核对，后台任务按原权限写入。
 * @param actor 当前操作者
 */
export function requireEditor(actor: Actor) {
  if (actor.kind !== "key" && !canCurate(actor) && !actor.bilibiliBound)
    throw fail(403, "请先绑定 B 站账号后再编辑曲库", "BILIBILI_BIND_REQUIRED");
  return actorKey(actor);
}

/**
 * 是否可以管理站点（订阅、企划导入、API Key、维护设置、停用账号；状态页看提交人与错误原文）：
 * 登录账号的分级为 admin 时可以管理站点
 * @param actor 当前登录账号
 */
export const canManage = (actor: Actor) => actor.role === "admin";

/**
 * 是否可以整理曲库（docs/redesign.md §7）：受信任账号（profiles.role = 'trusted'）、管理员和
 * 本站的后台任务（企划自动导入要建分类）。
 * 普通账号只能往曲库里补东西（新建歌曲、添加资源、勾已有分类、改别名关键词备注、挂歌、标人声、
 * 把机器收录的资源标为通过）；改已有歌的曲名演唱者、排除与撤销排除、删除、处理报错、
 * 分类的新建改名删除合并移动排序要能整理
 * @param actor 当前登录账号
 */
export const canCurate = (actor: Actor) =>
  actor.kind === "system" || actor.role === "trusted" || canManage(actor);

/**
 * 生成记录 id：前缀加 16 位随机小写字母数字
 * @param prefix s（歌曲）、v（资源）、c（分类）、u（订阅）或 k（API Key）
 */
export function newId(prefix: "s" | "v" | "c" | "a" | "u" | "k") {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return (
    prefix +
    "_" +
    [...randomBytes(16)].map((byte) => alphabet[byte % 36]).join("")
  );
}

export const catalogIdPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 校验客户端指定的记录 id */
export function checkId(value: unknown, label = "id"): string {
  if (typeof value !== "string" || !catalogIdPattern.test(value))
    throw fail(400, label + " 格式不正确");
  return value;
}

function text(value: unknown, label: string, max: number, required = false) {
  if (typeof value !== "string") throw fail(400, label + "必须是文字");
  const trimmed = value.trim();
  if (required && !trimmed) throw fail(400, label + "不能为空");
  if (trimmed.length > max) throw fail(400, label + "过长");
  return trimmed;
}

function textList(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length > 50)
    throw fail(400, label + "格式不正确");
  return value.map((item) => text(item, label, 200)).filter(Boolean);
}

export function parseUniqueTexts(value: unknown, label: string) {
  return [...new Set(textList(value, label))];
}

function ids(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length > 200)
    throw fail(400, label + "格式不正确");
  return [...new Set(value.map((item) => checkId(item, label)))];
}

function nullableId(value: unknown, label: string) {
  return value === null ? null : checkId(value, label);
}

function videoStatus(value: unknown): VideoStatus {
  if (!videoStatuses.includes(value as VideoStatus))
    throw fail(400, "审核状态不正确");
  return value as VideoStatus;
}

function songStatus(value: unknown): SongStatus {
  if (!songStatuses.includes(value as SongStatus))
    throw fail(400, "歌曲状态只能是 active 或 excluded");
  return value as SongStatus;
}

function integer(value: unknown, label: string, min: number, max: number) {
  if (!Number.isInteger(value) || (value as number) < min)
    throw fail(400, label + "不正确");
  if ((value as number) > max) throw fail(400, label + "过大");
  return value as number;
}

function nullableInteger(
  value: unknown,
  label: string,
  min: number,
  max: number,
) {
  return value === null ? null : integer(value, label, min, max);
}

/**
 * 只取出请求里出现的字段并逐个校验，未出现的字段保持不变
 * @param value 请求中的 data
 * @param fields 字段名到校验函数的映射
 */
function pick<T>(
  value: unknown,
  fields: { [K in keyof T]-?: (input: unknown) => T[K] },
): T {
  if (!record(value)) throw fail(400, "data 格式不正确");
  const result: Partial<T> = {};
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) throw fail(400, "不支持的字段：" + key);
    result[key as keyof T] = fields[key as keyof T](value[key]);
  }
  return result as T;
}

// 资源来源：manual 手动新建，submission 提交链接，availability 失效检查补收，
// subscription:<订阅编号> 订阅扫描。
export const videoSourcePattern =
  /^(?:manual|submission|availability|subscription:[a-z0-9][a-z0-9_-]{0,63})$/i;

// 外部数据库里的编号：来源:类型:编号，如 llfans:version:123（docs/importer.md §2）
export const externalRefPattern = /^[a-z0-9]+(:[\w.-]+)+$/;

export const parseSongFields = (value: unknown) =>
  pick<SongFields & { externalRef?: string }>(value, {
    title: (v) => text(v, "曲名", 200, true),
    artists: (v) => parseUniqueTexts(v, "演唱者"),
    aliases: (v) => parseUniqueTexts(v, "别名"),
    keywords: (v) => parseUniqueTexts(v, "关键词"),
    groupId: (v) => nullableId(v, "同曲组"),
    note: (v) => text(v, "备注", 2000),
    status: songStatus,
    categoryIds: (v) => ids(v, "分类"),
    // 只能在新建时给（企划导入），之后不能改
    externalRef: (v) => {
      if (
        typeof v !== "string" ||
        v.length > 120 ||
        !externalRefPattern.test(v)
      )
        throw fail(400, "外部编号格式不正确");
      return v;
    },
  });

const scoreTime =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

function parseVocalScores(value: unknown): VocalScores {
  if (!record(value) || !Object.keys(value).length)
    throw fail(400, "请提供至少一个模型的人声分数");
  const scores: Record<string, VocalScore> = {};
  for (const [model, score] of Object.entries(value)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(model) || !record(score))
      throw fail(400, "人声模型名称或分数格式不正确");
    const { mean, coverage, at, result } = score;
    if (mean !== null && (typeof mean !== "number" || !Number.isFinite(mean)))
      throw fail(400, "人声分数 mean 必须是数字或 null");
    if (
      coverage !== undefined &&
      (typeof coverage !== "number" || !Number.isFinite(coverage))
    )
      throw fail(400, "人声分数 coverage 必须是数字");
    if (
      typeof at !== "string" ||
      !scoreTime.test(at) ||
      !Number.isFinite(Date.parse(at)) ||
      new Date(at.slice(0, 10)).toISOString().slice(0, 10) !== at.slice(0, 10)
    )
      throw fail(400, "人声分数 at 必须是带时区的 ISO 时间");
    if (result !== undefined && result !== "on" && result !== "off")
      throw fail(400, "人声分数 result 只能是 on 或 off");
    scores[model] = {
      mean,
      at,
      ...(coverage !== undefined && { coverage }),
      ...(result && { result }),
    };
  }
  return scores;
}

export const parseVideoFields = (value: unknown) =>
  pick<
    VideoFields & {
      vocalScores?: VocalScores;
      bvid?: string;
      cid?: number | null;
      source?: string;
      sourceTags?: string[];
      season?: VideoSeason | null;
    }
  >(value, {
    bvid: (v) => {
      if (typeof v !== "string" || !bvidPattern.test(v))
        throw fail(400, "BV 号格式不正确");
      return v;
    },
    page: (v) => integer(v, "分 P", 1, 9999),
    // 只在收录时写入
    cid: (v) => nullableInteger(v, "分 P 编号", 1, 2 ** 53 - 1),
    songId: (v) => nullableId(v, "歌曲"),
    title: (v) => text(v, "视频标题", 500, true),
    partTitle: (v) => text(v, "分 P 标题", 500),
    uploaderMid: (v) => nullableInteger(v, "UP 主编号", 1, 2 ** 53 - 1),
    durationSec: (v) => nullableInteger(v, "时长", 0, 86400),
    priority: (v) => {
      if (typeof v !== "number" || !Number.isFinite(v))
        throw fail(400, "排序权重不正确");
      return v;
    },
    status: videoStatus,
    vocalScores: parseVocalScores,
    vocal: (v) => {
      if (!vocals.includes(v as Vocal))
        throw fail(400, "人声只能是 on、off 或 unknown");
      return v as Vocal;
    },
    available: (v) => {
      if (typeof v !== "boolean") throw fail(400, "可用状态不正确");
      return v;
    },
    keywords: (v) => parseUniqueTexts(v, "关键词"),
    note: (v) => text(v, "备注", 2000),
    source: (v) => {
      const value = text(v, "来源", 50, true);
      if (!videoSourcePattern.test(value)) throw fail(400, "来源不正确");
      return value;
    },
    // 只在收录时写入
    sourceTags: (v) => parseUniqueTexts(v, "B 站标签"),
    // 只在收录时写入（applyOne 挡住其他来源）
    season: (v) => {
      if (v === null) return null;
      if (
        !record(v) ||
        Object.keys(v).length !== 2 ||
        typeof v.title !== "string" ||
        typeof v.itemTitle !== "string"
      )
        throw fail(400, "合集信息格式不正确");
      return {
        title: text(v.title, "合集名", 500),
        itemTitle: text(v.itemTitle, "合集内标题", 500),
      };
    },
  });

export const parseCategoryFields = (value: unknown) =>
  pick<CategoryFields>(value, {
    name: (v) => text(v, "分类名", 100, true),
    aliases: (v) => textList(v, "别名"),
    parentId: (v) => nullableId(v, "上级分类"),
  });

export const parseArtistFields = (value: unknown) =>
  pick<ArtistFields>(value, {
    name: (v) => text(v, "演唱者名", 200, true),
    aliases: (v) => parseUniqueTexts(v, "别名"),
  });

export { record as isRecord };
