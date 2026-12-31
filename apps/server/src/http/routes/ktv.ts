import type { FastifyPluginAsync } from "fastify";
import { createKtvClient } from "@/modules/ktv/client.js";
import { queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

/**
 * 注册 KTV 包厢查询、单曲点歌与批量点歌路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（KTV 客户端与限流器）
 */
export const ktvRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { ktv = createKtvClient(), rateLimit },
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
      // 用服务器时间：网页点歌时原样带回，不受用户电脑时钟不准的影响
      confirmedAt: Date.now(),
    };
  });
  // 向 KTV 包厢直接添加单首歌曲
  app.post<JsonRoute>("/api/ktv/song", async ({ body }) => ktv.add(body));
  // 批量点歌的一批（最多 20 首）：浏览器按批顺序提交，这里核对房间后转给点歌平台
  app.post<JsonRoute>("/api/ktv/songs", async (request) => {
    rateLimit(request.headers, request.routeOptions.url!, 120);
    return ktv.addMany(request.body);
  });
};
