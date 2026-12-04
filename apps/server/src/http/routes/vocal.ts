import type { FastifyPluginAsync } from "fastify";
import { receiveVocalResults } from "@/modules/vocal/service.js";
import { workerAccount } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

/**
 * 注册人声检测路由：工作程序（有 vocal 权限的 API Key）交检测结果
 */
export const vocalRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.post<JsonRoute>("/api/vocal/results", async (request) =>
    receiveVocalResults(pool, request.body, await workerAccount(pool, request)),
  );
};
