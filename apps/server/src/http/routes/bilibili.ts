import type {
  FastifyInstance,
  FastifyPluginAsync,
  FastifyReply,
} from "fastify";
import { searchCacheKey } from "@atlas/bilibili";
import type { BilibiliResult } from "@atlas/bilibili";
import { bilibili, searchBilibili } from "@/infra/bilibili/runtime.js";
import { logFault } from "@/http/logging.js";
import { account, queryValue, requestOrigin } from "@/http/request.js";
import type { ApiOptions, QueryRoute } from "@/http/request.js";
import { requireEditor } from "@/modules/catalog/model.js";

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

/** ECS 搜索先核对编辑权限，服务端可复用结果，浏览器响应沿用账号接口的缓存和跨域规则。 */
export const bilibiliSearchRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get<QueryRoute>(searchPath, async (request, reply) => {
    requireEditor(await account(pool, request));
    const result = await searchBilibili(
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
        waitUntil(promise) {
          promise.catch((error) =>
            logFault(app.log, "Bilibili cache write failed", error),
          );
        },
      },
    );
    return reply.code(result.status).send(result.body);
  });
};

/** 注册公开的合集与来源分页代理，返回支持的方法供 405 响应使用。 */
export function registerBilibili(app: FastifyInstance) {
  app.register(async (routes) => {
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
  });
  return new Map([
    [collectionPath, "GET"],
    [sourcePath, "GET"],
  ]);
}
