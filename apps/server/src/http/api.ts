import type { FastifyInstance } from "fastify";
import { assertWriteOrigin, setApiCors } from "./cors.js";
import { createRateLimit } from "./rate-limit.js";
import type { ApiOptions } from "./request.js";
import { badRequest } from "./response.js";
import { accountRoutes } from "./routes/accounts.js";
import { favoriteRoutes } from "./routes/favorites.js";
import { healthRoutes } from "./routes/health.js";
import { ktvRoutes } from "./routes/ktv.js";
import { catalogRoutes } from "./routes/catalog.js";
import { submissionRoutes } from "./routes/submissions.js";
import { statusRoutes } from "./routes/status.js";
import { workerRoutes } from "./routes/workers.js";
import { importerRoutes } from "./routes/importer.js";
import { subscriptionRoutes } from "./routes/subscriptions.js";
import { vocalRoutes } from "./routes/vocal.js";
import { forgetSiteStatus } from "@/modules/status/service.js";

/**
 * 注册全部业务 API 路由，并统一挂载跨域、写请求来源校验、限流与只读拦截钩子
 * @param app Fastify 应用实例
 * @param options API 路由共享依赖（数据库连接池、只读开关、KTV 客户端）
 * @param allowedOrigins 允许跨域请求的来源白名单
 * @returns 每条已注册路径支持的 HTTP 方法集合，供 405 响应使用
 */
export function registerApi(
  app: FastifyInstance,
  options: Omit<ApiOptions, "rateLimit">,
  allowedOrigins: string[],
) {
  const rateLimit = createRateLimit();
  const methods = new Map<string, Set<string>>();
  app.register(async (api) => {
    // 记录每条 API 路径支持的 HTTP 方法，供顶层 notFound 处理器返回 405 与 Allow 头
    api.addHook("onRoute", ({ url, method }) => {
      const supported = methods.get(url) ?? new Set<string>();
      for (const value of Array.isArray(method) ? method : [method])
        supported.add(value);
      methods.set(url, supported);
    });
    // 请求入口校验：设置禁缓存与 CORS，写请求额外校验来源、JSON 类型和路由级限流
    api.addHook("onRequest", async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      setApiCors(request, reply, allowedOrigins);
      if (request.method === "GET" || request.method === "HEAD") return;
      assertWriteOrigin(request, allowedOrigins);
      if (
        request.headers["content-type"]
          ?.split(";", 1)[0]
          .trim()
          .toLowerCase() !== "application/json"
      )
        throw badRequest("请求必须使用 application/json");
      const route = request.routeOptions.url!;
      // 登录与账号相关接口收紧到每分钟 10 次，普通写接口每分钟 120 次
      rateLimit(
        request.headers,
        route,
        route.startsWith("/api/users/") || route === "/api/admin/login"
          ? 10
          : 120,
      );
    });
    // 请求体解析后执行账号级登录限流和全局只读模式拦截
    api.addHook("preHandler", async (request) => {
      if (request.method === "GET" || request.method === "HEAD") return;
      // 针对同一用户名单独限流（每分钟 5 次），防止暴力撞库
      if (request.routeOptions.url === "/api/users/login") {
        const { username } = (request.body ?? {}) as { username?: unknown };
        rateLimit(
          request.headers,
          "account:" +
            String(username || "")
              .trim()
              .toLowerCase(),
          5,
        );
      }
      if (options.readOnly)
        throw Object.assign(Error("正在迁移数据，请稍后再保存"), {
          status: 503,
        });
    });
    // 写请求成功后丢掉状态页缓存，刚审核、收录完打开状态页就能看到新的数量
    api.addHook("onSend", async (request, reply, payload) => {
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        reply.statusCode < 400
      )
        forgetSiteStatus();
      return payload;
    });
    // 依次注册各业务模块路由插件
    for (const register of [
      healthRoutes,
      accountRoutes,
      favoriteRoutes,
      catalogRoutes,
      submissionRoutes,
      subscriptionRoutes,
      statusRoutes,
      workerRoutes,
      importerRoutes,
      vocalRoutes,
      ktvRoutes,
    ])
      api.register(register, { ...options, rateLimit });
  });
  return methods;
}
