import { createBilibiliClient, toResponse } from "@atlas/bilibili";
import type { SearchCache, SearchResult } from "@atlas/bilibili";

const bilibili = createBilibiliClient();

const searchCache: SearchCache = {
  async match(key) {
    return (await caches.default.match(new Request(key)))?.json<SearchResult>();
  },
  async put(key, result) {
    await caches.default.put(new Request(key), toResponse(result));
  },
};

export default {
  /** 处理边缘健康检查和 B 站查询。共享客户端没有匹配到 API 时，交给 Cloudflare 的静态资源绑定处理。 */
  async fetch(request, env, context) {
    if (new URL(request.url).pathname === "/api/health") {
      return new Response(
        JSON.stringify({ service: "nicokara-atlas", success: true }),
        {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }
    const response = await bilibili.fetch(request, {
      cache: searchCache,
      waitUntil(promise) {
        context.waitUntil(promise);
      },
    });
    return response || env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<AtlasWorkerEnv>;
