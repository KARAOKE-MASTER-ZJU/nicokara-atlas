import { randomBytes } from "node:crypto";
import {
  bvidPattern,
  songStatuses,
  videoStatuses,
  vocals,
  tagKinds,
  tagScopes,
} from "@atlas/shared/rules/catalog";
import type {
  SongStatus,
  VideoStatus,
  Vocal,
  SongFields,
  TagFields,
  VideoFields,
} from "@atlas/shared/rules/catalog";
import type { Actor } from "@/modules/accounts/model.js";

export type Entity = "song" | "video" | "tag";

/**
 * 构造带状态码与错误码的异常
 * @param status HTTP 状态码
 * @param message 返回给客户端的提示
 * @param code 机器可读的错误码
 */
export const fail = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/** 操作日志里记录的操作者，如 user:<id>、admin:<id> */
export const actorKey = (actor: Actor) =>
  (actor.kind || "user") + ":" + actor.id;

/**
 * 确认操作者可以编辑曲库，并返回日志里使用的操作者标识
 * 目前所有已登录账号都能编辑；用户分级（profiles.role）后只改这里
 * @param actor 当前登录账号
 */
export function requireEditor(actor: Actor) {
  return actorKey(actor);
}

/**
 * 是否可以管理站点（订阅、企划导入、API Key、维护设置、停用账号；状态页看提交人与错误原文）：
 * 管理员账号，或分级为 admin 的普通账号
 * @param actor 当前登录账号
 */
export const canManage = (actor: Actor) =>
  actor.kind === "admin" || actor.role === "admin";

/**
 * 是否可以审核（通过、排除、撤销排除、处理报错）：所有登录账号（docs/redesign.md §7）。
 * 滥用靠按账号限流（quota.ts）、状态页的修改统计、停用账号与备份兜底；
 * 以后要收回给受信任的人，只改这里
 * @param actor 当前登录账号
 */
export const canReview = (actor: Actor) =>
  actor.kind === "user" || canManage(actor);

/**
 * 生成记录 id：前缀加 16 位随机小写字母数字
 * @param prefix s（歌曲）、v（资源）、t（标签）、u（订阅）或 k（API Key）
 */
export function newId(prefix: "s" | "v" | "t" | "u" | "k") {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return (
    prefix +
    "_" +
    [...randomBytes(16)].map((byte) => alphabet[byte % 36]).join("")
  );
}

const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 校验客户端指定的记录 id */
export function checkId(value: unknown, label = "id"): string {
  if (typeof value !== "string" || !idPattern.test(value))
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

function texts(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length > 50)
    throw fail(400, label + "格式不正确");
  return [
    ...new Set(value.map((item) => text(item, label, 200)).filter(Boolean)),
  ];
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

// 外部数据库里的编号：来源:类型:编号，如 llfans:version:123（docs/importer.md §2）
export const externalRefPattern = /^[a-z0-9]+(:[\w.-]+)+$/;

export const parseSongFields = (value: unknown) =>
  pick<SongFields & { externalRef?: string }>(value, {
    title: (v) => text(v, "曲名", 200, true),
    artist: (v) => text(v, "演唱者", 200),
    aliases: (v) => texts(v, "别名"),
    keywords: (v) => texts(v, "关键词"),
    groupId: (v) => nullableId(v, "同曲组"),
    note: (v) => text(v, "备注", 2000),
    status: songStatus,
    tagIds: (v) => ids(v, "标签"),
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

export const parseVideoFields = (value: unknown) =>
  pick<
    VideoFields & {
      bvid?: string;
      page?: number;
      source?: string;
      sourceTags?: string[];
    }
  >(value, {
    bvid: (v) => {
      if (typeof v !== "string" || !bvidPattern.test(v))
        throw fail(400, "BV 号格式不正确");
      return v;
    },
    page: (v) => integer(v, "分 P", 1, 9999),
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
    vocal: (v) => {
      if (!vocals.includes(v as Vocal))
        throw fail(400, "人声只能是 on、off 或 unknown");
      return v as Vocal;
    },
    available: (v) => {
      if (typeof v !== "boolean") throw fail(400, "可用状态不正确");
      return v;
    },
    keywords: (v) => texts(v, "关键词"),
    note: (v) => text(v, "备注", 2000),
    tagIds: (v) => ids(v, "标签"),
    source: (v) => text(v, "来源", 50, true),
    // 只在收录时写入
    sourceTags: (v) => texts(v, "B 站标签"),
  });

export const parseTagFields = (value: unknown) =>
  pick<TagFields>(value, {
    name: (v) => text(v, "标签名", 100, true),
    scope: (v) => {
      if (!tagScopes.includes(v as never)) throw fail(400, "标签范围不正确");
      return v as TagFields["scope"];
    },
    kind: (v) => {
      if (!tagKinds.includes(v as never)) throw fail(400, "标签类型不正确");
      return v as TagFields["kind"];
    },
    group: (v) => (v === null ? null : text(v, "分组", 50) || null),
    order: (v) => nullableInteger(v, "排序", 0, 1_000_000),
    aliases: (v) => texts(v, "别名"),
  });

export { record as isRecord };
