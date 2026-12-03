import type { FastifyPluginAsync } from "fastify";
import { createKtvClient } from "@/modules/ktv/client.js";
import {
  createKtvBatch,
  readKtvBatch,
  resumeKtvBatch,
} from "@/modules/ktv/batch-service.js";
import { queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

/**
 * 注册 KTV 包厢查询、单曲点歌与批量点歌任务路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池、KTV 客户端与限流器）
 */
export const ktvRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, ktv = createKtvClient(), rateLimit },
) => {
  // 查询 KTV 包厢当前信息与已点歌曲数（读接口单独限流，每分钟 60 次）
  app.get<QueryRoute>("/api/ktv/room", async (request) => {
    rateLimit(request.headers, request.routeOptions.url!, 60);
    const room = await ktv.readRoom(
      queryValue(request.query, "roomId") ?? null,
      queryValue(request.query, "uuid") ?? null,
    );
    return {
      roomId: room.roomId,
      uuid: room.uuid,
      queuedCount: room.queuedCount,
    };
  });
  // 向 KTV 包厢直接添加单首歌曲
  app.post<JsonRoute>("/api/ktv/song", async ({ body }) => ktv.add(body));
  // 创建或恢复批量点歌异步任务，立即返回 202
  app.post<JsonRoute>("/api/ktv/batches", async ({ body }, reply) => {
    reply.code(202);
    return body.action === "resume"
      ? resumeKtvBatch(pool, body)
      : createKtvBatch(pool, body, ktv);
  });
  // 轮询批量点歌任务进度（每分钟限流 120 次）
  app.get<QueryRoute>("/api/ktv/batches", async (request) => {
    rateLimit(request.headers, request.routeOptions.url!, 120);
    return readKtvBatch(pool, queryValue(request.query, "id") ?? null);
  });
};
