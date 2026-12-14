import type { FastifyPluginAsync } from "fastify";
import {
  createSubscription,
  deleteSubscription,
  listSubscriptions,
  startAvailabilityCheck,
  startScan,
  stopScan,
  updateSubscription,
} from "@/modules/subscriptions/service.js";
import {
  readMaintenance,
  updateSettings,
} from "@/modules/subscriptions/settings.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

type RecordRoute = JsonRoute & { Params: { id: string } };

/**
 * 注册订阅管理路由（仅管理员，docs/redesign.md §6）
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池、B 站读取）
 */
export const subscriptionRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, readers },
) => {
  app.get("/api/subscriptions", async (request) =>
    listSubscriptions(pool, await account(pool, request)),
  );
  app.post<JsonRoute>("/api/subscriptions", async (request, reply) => {
    const created = await createSubscription(
      pool,
      request.body,
      await account(pool, request),
      readers,
    );
    reply.code(201);
    return created;
  });
  app.patch<RecordRoute>("/api/subscriptions/:id", async (request) =>
    updateSubscription(
      pool,
      request.params.id,
      request.body,
      await account(pool, request),
    ),
  );
  app.delete<RecordRoute>("/api/subscriptions/:id", async (request) =>
    deleteSubscription(pool, request.params.id, await account(pool, request)),
  );
  // 请求扫描，返回当前状态和排队位置。
  app.post<RecordRoute>(
    "/api/subscriptions/:id/run",
    async (request, reply) => {
      const subscription = await startScan(
        pool,
        request.params.id,
        await account(pool, request),
        readers,
      );
      reply.code(202);
      return subscription;
    },
  );

  app.post<RecordRoute>("/api/subscriptions/:id/stop", async (request) =>
    stopScan(pool, request.params.id, await account(pool, request)),
  );

  // 订阅与失效检查的设置和运行状态
  app.get("/api/maintenance", async (request) =>
    readMaintenance(pool, await account(pool, request)),
  );
  app.patch<JsonRoute>("/api/maintenance", async (request) =>
    updateSettings(pool, request.body, await account(pool, request)),
  );
  // 立即开始一次失效检查（后台进行）
  app.post<JsonRoute>("/api/maintenance/check", async (request, reply) => {
    const result = await startAvailabilityCheck(
      pool,
      await account(pool, request),
      readers,
    );
    reply.code(202);
    return result;
  });
};
