import type {
  BilibiliClient,
  CollectionQuery,
  Fetcher,
  SearchAdmission,
  SearchStorage,
  SourceQuery,
} from "./model.js";
import { createMemorySearchStorage } from "./cache.js";
import { readCollection } from "./collection.js";
import { toResponse } from "./result.js";
import { createSearch, searchCacheKey } from "./search.js";
import { AdaptiveSearchPolicy } from "./search-policy.js";
import { readSourcePage } from "./source-import.js";

export { createSearchCache } from "./cache.js";
export { toResponse } from "./result.js";
export { enrichVideoDuration, searchCacheKey } from "./search.js";
export {
  AdaptiveSearchPolicy,
  abortableSleep,
  rejectionTier,
} from "./search-policy.js";
export { readSearchPage } from "./search-results.js";
export {
  detectImportSource,
  parseImportSource,
  signSourceQuery,
} from "./source-import.js";
export { fetchUpstream } from "./upstream.js";
export { readUserCard } from "./user-card.js";
export { createVideoReader } from "./video-details.js";
export {
  applyVideoWeight,
  calculateVideoWeight,
  countCollectionSongs,
  WEIGHT_VERSION,
} from "./video-weight.js";
export { buildVisitorCookie } from "./visitor-session.js";
export type * from "./model.js";
export const searchPreflightHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

/**
 * 创建 B 站客户端实例（聚合关键词搜索、视频合集读取、来源分页和 HTTP 路由转发）
 * @param options.policy 限速与退避策略，默认使用内存自适应策略
 * @param options.storage 搜索结果持久化存储（Node 后端传入 PostgreSQL 实现，默认内存存储）
 * @returns 包含方法调用和 fetch 路由入口的客户端对象
 */
export function createBilibiliClient({
  policy = new AdaptiveSearchPolicy(),
  storage = createMemorySearchStorage(),
}: {
  policy?: AdaptiveSearchPolicy;
  storage?: SearchStorage;
} = {}): BilibiliClient {
  const search = createSearch({ policy, storage });
  const collection = (
    input: CollectionQuery,
    fetcher?: Fetcher,
    { policy: ratePolicy = policy }: { policy?: SearchAdmission } = {},
  ) => readCollection(input, fetcher, { policy: ratePolicy });
  const source = (
    input: SourceQuery,
    {
      fetcher,
      policy: ratePolicy = policy,
    }: { fetcher?: Fetcher; policy?: SearchAdmission } = {},
  ) => readSourcePage(input, { fetcher, policy: ratePolicy });
  return {
    policy,
    search: search.run,
    readCollection: collection,
    readSourcePage: source,
    enrichSearchCandidate: search.enrichSearchCandidate,
    async fetch(request, io) {
      const url = new URL(request.url),
        query = url.searchParams,
        { signal, method } = request;
      if (url.pathname === "/api/bilibili-collection" && method === "GET")
        return toResponse(
          await collection({
            url: query.get("url"),
            bulk: query.get("bulk") === "1",
            manual: query.get("manual") === "1",
            signal,
          }),
        );
      if (url.pathname === "/api/bilibili-source" && method === "GET")
        return toResponse(
          await source({
            kind: query.get("kind"),
            input: query.get("input"),
            page: query.get("page"),
            after: query.get("after") ?? undefined,
            metadata: query.get("metadata") === "1",
            signal,
          }),
        );
      if (url.pathname !== "/api/bilibili-search") return null;
      if (method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: searchPreflightHeaders,
        });
      return toResponse(
        await search.run(
          {
            keyword: query.get("keyword"),
            refresh: query.get("refresh") === "1",
            quick: query.get("quick") === "1",
            cacheKey: searchCacheKey(url),
            signal,
          },
          io,
        ),
      );
    },
  };
}
