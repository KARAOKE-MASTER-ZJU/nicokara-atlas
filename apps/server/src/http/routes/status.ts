import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { readRunVideos, readSiteStatus } from "@/modules/status/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions } from "@/http/request.js";

// 状态页公开：没登录按访客处理
const viewer = (pool: Pool, request: FastifyRequest) =>
  account(pool, request).catch((error) => {
    if ((error as { status?: number }).status === 401) return null;
    throw error;
  });

/**
 * 注册状态页路由：网站当前状态与运行记录明细
 */
export const statusRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, readOnly },
) => {
  app.get("/api/status", async (request) =>
    readSiteStatus(pool, await viewer(pool, request), readOnly),
  );
  app.get<{ Params: { id: string } }>("/api/status/runs/:id", async (request) =>
    readRunVideos(pool, request.params.id, await viewer(pool, request)),
  );
};
