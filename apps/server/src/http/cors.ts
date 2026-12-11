import type { FastifyReply, FastifyRequest } from "fastify";
import { requestOrigin } from "./request.js";

/**
 * 校验写请求的 Origin 头，阻止非同源且不在白名单内的跨站修改请求（防 CSRF）
 * @param request Fastify 请求对象
 * @param allowedOrigins 允许的跨域来源白名单
 */
export function assertWriteOrigin(
  request: FastifyRequest,
  allowedOrigins: string[],
) {
  const origin = request.headers.origin;
  if (
    origin &&
    origin !== requestOrigin(request.headers) &&
    !allowedOrigins.includes(origin)
  )
    throw Object.assign(Error("不允许跨站修改"), { status: 403 });
}

/**
 * 为白名单内的跨域请求写入带凭证支持的 CORS 响应头
 * @param request Fastify 请求对象
 * @param reply Fastify 响应对象
 * @param allowedOrigins 允许的跨域来源白名单
 * @returns 命中白名单并写入响应头时返回 true，否则返回 false
 */
export function setApiCors(
  request: FastifyRequest,
  reply: FastifyReply,
  allowedOrigins: string[],
) {
  const origin = request.headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) return false;
  reply.headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  });
  return true;
}

/**
 * 处理白名单来源的 CORS 预检（OPTIONS）请求并返回 204
 * @param request Fastify 请求对象
 * @param reply Fastify 响应对象
 * @param allowedOrigins 允许的跨域来源白名单
 * @returns 已作为合法预检响应处理时返回 true，否则返回 false
 */
export function corsPreflight(
  request: FastifyRequest,
  reply: FastifyReply,
  allowedOrigins: string[],
) {
  if (!setApiCors(request, reply, allowedOrigins)) return false;
  reply
    .headers({
      "Cache-Control": "no-store",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, Authorization, Content-Encoding",
    })
    .code(204)
    .send();
  return true;
}
