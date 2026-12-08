import type { FastifyPluginAsync } from "fastify";
import { setVocal } from "@/modules/vocal/service.js";
import { workerAccount } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

type VocalRoute = JsonRoute & { Params: { id: string } };

/**
 * 注册人声路由：有 vocal 权限的 API Key（外挂的人声检测程序）设置资源的人声
 */
export const vocalRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.put<VocalRoute>("/api/vocal/videos/:id", async (request) =>
    setVocal(
      pool,
      request.params.id,
      request.body,
      await workerAccount(pool, request),
    ),
  );
};
