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
export {
  enrichVideoDuration,
  waitForNextSearchPage,
  searchCacheKey,
} from "./search.js";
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

/** 创建搜索、视频合集和来源分页共用的客户端。调用方可传入限速策略和存储，Node 服务据此接入 PostgreSQL。 */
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
            cacheKey: searchCacheKey(url),
            signal,
          },
          io,
        ),
      );
    },
  };
}
