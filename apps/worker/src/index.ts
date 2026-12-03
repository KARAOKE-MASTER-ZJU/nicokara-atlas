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
  /**
   * Cloudflare Worker 入口：依次处理健康检查、B 站代理接口，其余路径回落到静态资源
   * @param request 入站 HTTP 请求
   * @param env Worker 环境变量与静态资源绑定
   * @param context 执行上下文（用于 waitUntil 异步写缓存）
   * @returns HTTP 响应
   */
  async fetch(request, env, context) {
    // 健康检查接口，直接返回服务存活状态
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
    // 先交给 B 站共享客户端匹配 /api/bilibili-* 路由
    const response = await bilibili.fetch(request, {
      cache: searchCache,
      waitUntil(promise) {
        context.waitUntil(promise);
      },
    });
    // 未命中 API 时回落到静态站点资源
    return response || env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<AtlasWorkerEnv>;
