import type { IncomingHttpHeaders } from "node:http";
import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { KtvClient } from "@/modules/ktv/client.js";
import type { SubmissionReaders } from "@/modules/submissions/service.js";
import { resolveActor } from "@/modules/accounts/service.js";
import { readToken } from "./session.js";
import type { createRateLimit } from "./rate-limit.js";
import type { UserCardReader } from "@/modules/accounts/bilibili-bindings.js";

// API 路由插件共享的依赖配置
export interface ApiOptions {
  pool: Pool; // 数据库连接池
  readOnly: boolean; // 全局只读模式开关
  ktv?: KtvClient; // 可选的 KTV 点歌客户端
  readers: SubmissionReaders; // 收录资源时读取 B 站视频与列表（测试可替换）
  readUserCard: UserCardReader;
  bilibiliMinLevel: number;
  deltaMaxChanges: number; // 增量最多跨越的操作日志条数
  rateLimit: ReturnType<typeof createRateLimit>; // 限流检查函数
}

// JSON 请求体路由泛型定义
export type JsonRoute = { Body: Record<string, unknown> };
// 查询字符串路由泛型定义
export type QueryRoute = {
  Querystring: Record<string, string | string[] | undefined>;
};

/**
 * 读取查询参数中的单个字符串值（重名参数时取第一个）
 * @param query 请求查询参数对象
 * @param key 参数名
 * @returns 对应的字符串值或 undefined
 */
export function queryValue(query: QueryRoute["Querystring"], key: string) {
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * 根据请求头（反向代理协议头与 Host）还原当前服务的 Origin
 * @param headers HTTP 请求头
 * @returns 标准化后的 origin 字符串
 */
export function requestOrigin(headers: IncomingHttpHeaders) {
  return new URL(
    `${headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${headers.host || "127.0.0.1"}`,
  ).origin;
}

/**
 * 从请求头提取会话令牌并解析当前登录账号；API Key 在这里一律拒绝（403），
 * 认 Key 的接口改调 accountOrKey，由各接口按 Key 的权限（keys/permissions.ts）决定
 * @param pool 数据库连接池
 * @param request Fastify 请求对象
 * @returns 当前登录账号；未登录或令牌无效时抛出 401
 */
export async function account(pool: Pool, request: FastifyRequest) {
  const actor = await resolveActor(pool, readToken(request.headers));
  if (actor.kind === "key")
    throw Object.assign(new Error("这个接口不接受 API Key"), {
      status: 403,
      code: "KEY_NOT_ALLOWED",
    });
  return actor;
}

/**
 * 认 Key 的接口用（曲库写入、工作程序协议、交目录）：登录账号或 API Key 都解析，
 * 由各接口按账号分级或 Key 的权限（keys/permissions.ts）决定能不能做（docs/importer.md §4.1）
 * @param pool 数据库连接池
 * @param request Fastify 请求对象
 */
export function accountOrKey(pool: Pool, request: FastifyRequest) {
  return resolveActor(pool, readToken(request.headers));
}
