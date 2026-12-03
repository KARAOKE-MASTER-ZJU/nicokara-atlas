import type { FastifyPluginAsync } from "fastify";
import {
  createSubscription,
  deleteSubscription,
  listSubscriptions,
  startScan,
  updateSubscription,
} from "@/modules/subscriptions/service.js";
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
  // 立即扫描：后台开始，马上返回 202
  app.post<RecordRoute>(
    "/api/subscriptions/:id/run",
    async (request, reply) => {
      const started = await startScan(
        pool,
        request.params.id,
        await account(pool, request),
        readers,
      );
      reply.code(202);
      return started;
    },
  );
};
