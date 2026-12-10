import type { FastifyPluginAsync } from "fastify";
import { searchCacheKey } from "@atlas/bilibili";
import { searchBilibili } from "@/infra/bilibili/runtime.js";
import { logFault } from "@/http/logging.js";
import { account, queryValue, requestOrigin } from "@/http/request.js";
import type { ApiOptions, QueryRoute } from "@/http/request.js";
import { requireEditor } from "@/modules/catalog/model.js";

const searchPath = "/api/bilibili-search";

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
