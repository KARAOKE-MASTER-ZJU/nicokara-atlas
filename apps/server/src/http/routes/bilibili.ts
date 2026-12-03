import type { FastifyInstance, FastifyReply } from "fastify";
import { searchCacheKey, searchPreflightHeaders } from "@atlas/bilibili";
import type { BilibiliResult } from "@atlas/bilibili";
import { bilibili, searchBilibili } from "@/infra/bilibili/runtime.js";
import { corsPreflight } from "@/http/cors.js";
import { logFault } from "@/http/logging.js";
import { queryValue, requestOrigin } from "@/http/request.js";
import type { QueryRoute } from "@/http/request.js";

const searchPath = "/api/bilibili-search";
const collectionPath = "/api/bilibili-collection";
const sourcePath = "/api/bilibili-source";

/**
 * 将 B 站客户端返回的统一结果透传为 Fastify 响应
 * @param reply Fastify 响应对象
 * @param result 包含状态码、响应头和响应体的 B 站结果
 * @returns Fastify 响应结果
 */
const send = (
  reply: FastifyReply,
  { status, headers, body }: BilibiliResult<unknown>,
) => reply.code(status).headers(headers).send(body);

/**
 * 注册公开的 B 站搜索、合集读取与来源分页代理路由
 * @param app Fastify 应用实例
 * @param allowedOrigins 允许跨域请求的来源白名单
 * @returns 公开路径与允许 HTTP 方法字符串的映射表，供 405 响应使用
 */
export function registerBilibili(
  app: FastifyInstance,
  allowedOrigins: string[],
) {
  app.register(async (routes) => {
    // 关键词检索 B 站视频（支持缓存与异步写缓存）
    routes.get<QueryRoute>(searchPath, async (request, reply) =>
      send(
        reply,
        await searchBilibili(
          {
            keyword: queryValue(request.query, "keyword"),
            refresh: queryValue(request.query, "refresh") === "1",
            quick: queryValue(request.query, "quick") === "1",
            cacheKey: searchCacheKey(
              new URL(request.url, requestOrigin(request.headers)),
            ),
            signal: request.signal,
          },
          {
            // 后台落库缓存失败时只记录脱敏故障日志，不中断已返回的响应
            waitUntil(promise) {
              promise.catch((error) =>
                logFault(app.log, "Bilibili cache write failed", error),
              );
            },
          },
        ),
      ),
    );
    // 读取 B 站合集/播单下的视频列表
    routes.get<QueryRoute>(collectionPath, async ({ query, signal }, reply) =>
      send(
        reply,
        await bilibili.readCollection({
          url: queryValue(query, "url"),
          bulk: queryValue(query, "bulk") === "1",
          manual: queryValue(query, "manual") === "1",
          signal,
        }),
      ),
    );
    // 分页读取指定 UP 主/收藏夹等来源页的视频列表
    routes.get<QueryRoute>(sourcePath, async ({ query, signal }, reply) =>
      send(
        reply,
        await bilibili.readSourcePage({
          kind: queryValue(query, "kind"),
          input: queryValue(query, "input"),
          page: queryValue(query, "page"),
          after: queryValue(query, "after"),
          metadata: queryValue(query, "metadata") === "1",
          signal,
        }),
      ),
    );
    // 搜索接口预检：先按白名单校验 CORS，未命中时回退公开搜索预检头
    routes.options(searchPath, async (request, reply) => {
      if (!corsPreflight(request, reply, allowedOrigins))
        return reply.code(204).headers(searchPreflightHeaders).send();
    });
  });
  return new Map([
    [searchPath, "GET, OPTIONS"],
    [collectionPath, "GET"],
    [sourcePath, "GET"],
  ]);
}
