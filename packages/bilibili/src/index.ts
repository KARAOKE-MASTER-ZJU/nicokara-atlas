import type { BilibiliClient, Fetcher, SearchStorage } from "./model.js";
import { createMemorySearchStorage } from "./cache.js";
import { readCollection } from "./collection.js";
import { createBilibiliGateway } from "./gateway.js";
import { toResponse } from "./result.js";
import { createSearch, searchCacheKey } from "./search.js";
import { BilibiliRequestPolicy } from "./request-policy.js";
import {
  readSeasonCollection,
  readSourcePage,
  readSourceTitle,
} from "./source-import.js";
import { readUserCard } from "./user-card.js";
import { readVideoDetails } from "./video-details.js";

export { createSearchCache } from "./cache.js";
export { searchCacheKey } from "./search.js";
export { AdaptiveSearchPolicy, abortableSleep } from "./search-policy.js";
export { BilibiliRequestPolicy } from "./request-policy.js";
export type { RequestPolicyOptions } from "./request-policy.js";
export { isBilibiliRejection } from "./result.js";
export { readSearchPage } from "./search-results.js";
export { detectImportSource, parseImportSource } from "./source-import.js";
export { buildVisitorCookie } from "./gateway.js";
export { fetchUpstream } from "./upstream.js";
export {
  applyVideoWeight,
  calculateVideoWeight,
  countCollectionSongs,
  WEIGHT_VERSION,
} from "./video-weight.js";
export type * from "./model.js";
export const searchPreflightHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

/**
 * 创建 B 站客户端实例：全部读取共用一个访客会话和一个请求出口
 * @param options.policy 按路径限速与退避策略，默认使用内存自适应策略
 * @param options.storage 搜索结果持久化存储（Node 后端传入 PostgreSQL 实现，默认内存存储）
 * @param options.fetcher 上游 fetch 实现，默认带超时的全局 fetch
 * @returns 包含方法调用和 fetch 路由入口的客户端对象
 */
export function createBilibiliClient({
  policy = new BilibiliRequestPolicy(),
  storage = createMemorySearchStorage(),
  fetcher,
}: {
  policy?: BilibiliRequestPolicy;
  storage?: SearchStorage;
  fetcher?: Fetcher;
} = {}): BilibiliClient {
  const gateway = createBilibiliGateway({ fetcher, policy });
  const search = createSearch({
    searchStorage: storage,
    gateway,
  });
  return {
    policy,
    search,
    readCollection: (input) => readCollection(input, gateway),
    readSourcePage: (input) => readSourcePage(input, gateway),
    readSourceTitle: (kind, input, signal) =>
      readSourceTitle(gateway, kind, input, signal),
    readSeasonCollection: (query) => readSeasonCollection(gateway, query),
    videoDetails: (id, options) => readVideoDetails(gateway, id, options),
    readUserCard: (mid, signal) => readUserCard(gateway, mid, signal),
    async fetch(request, io) {
      const url = new URL(request.url),
        query = url.searchParams,
        { signal, method } = request;
      if (url.pathname !== "/api/bilibili-search") return null;
      if (method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: searchPreflightHeaders,
        });
      return toResponse(
        await search(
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
