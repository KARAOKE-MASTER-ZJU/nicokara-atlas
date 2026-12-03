import type { FastifyInstance } from "fastify";
import { assertWriteOrigin, setApiCors } from "./cors.js";
import { createRateLimit } from "./rate-limit.js";
import type { ApiOptions } from "./request.js";
import { badRequest } from "./response.js";
import { accountRoutes } from "./routes/accounts.js";
import { favoriteRoutes } from "./routes/favorites.js";
import { healthRoutes } from "./routes/health.js";
import { ktvRoutes } from "./routes/ktv.js";
import { libraryRoutes } from "./routes/library.js";
import { resourceRoutes } from "./routes/resources.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { vocalRoutes } from "./routes/vocal.js";

/** 给业务路由统一加上写请求的来源、限流和只读检查。返回每条路径支持的方法，供 HTTP 层生成 405 响应。 */
export function registerApi(
  app: FastifyInstance,
  options: Omit<ApiOptions, "rateLimit">,
  allowedOrigins: string[],
) {
  const rateLimit = createRateLimit();
  const methods = new Map<string, Set<string>>();
  app.register(async (api) => {
    api.addHook("onRoute", ({ url, method }) => {
      const supported = methods.get(url) ?? new Set<string>();
      for (const value of Array.isArray(method) ? method : [method])
        supported.add(value);
      methods.set(url, supported);
    });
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
      rateLimit(
        request.headers,
        route,
        route.startsWith("/api/users/") || route === "/api/admin/login"
          ? 10
          : 120,
      );
    });
    api.addHook("preHandler", async (request) => {
      if (request.method === "GET" || request.method === "HEAD") return;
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
    for (const register of [
      healthRoutes,
      accountRoutes,
      favoriteRoutes,
      libraryRoutes,
      resourceRoutes,
      ktvRoutes,
      scheduleRoutes,
      vocalRoutes,
    ])
      api.register(register, { ...options, rateLimit });
  });
  return methods;
}
