import type { FastifyPluginAsync } from "fastify";
import { createKey, listKeys, revokeKey } from "@/modules/keys/service.js";
import {
  claimJob,
  heartbeat,
  listJobs,
  listWorkers,
  reportJob,
  requestJob,
} from "@/modules/workers/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

type IdRoute = { Params: { id: string }; Body: Record<string, unknown> };

/**
 * 注册 API Key 与外部工作程序路由（docs/importer.md §4.1、§4.2）
 */
export const workerRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // API Key（管理员）
  app.get("/api/keys", async (request) =>
    listKeys(pool, await account(pool, request)),
  );
  app.post<JsonRoute>("/api/keys", async (request, reply) => {
    reply.code(201);
    return createKey(pool, request.body, await account(pool, request));
  });
  app.delete<IdRoute>("/api/keys/:id", async (request) =>
    revokeKey(pool, request.params.id, await account(pool, request)),
  );

  // 工作程序：心跳、领任务、报进度 / 结束
  app.post<JsonRoute>("/api/workers/heartbeat", async (request) =>
    heartbeat(pool, request.body, await account(pool, request)),
  );
  app.post<JsonRoute>("/api/workers/jobs/claim", async (request, reply) => {
    const job = await claimJob(
      pool,
      request.body,
      await account(pool, request),
      request.signal,
    );
    if (!job) return reply.code(204).send();
    return job;
  });
  app.patch<IdRoute>("/api/workers/jobs/:id", async (request) =>
    reportJob(
      pool,
      request.params.id,
      request.body,
      await account(pool, request),
    ),
  );

  // 管理员查看与手动建任务
  app.get("/api/workers", async (request) =>
    listWorkers(pool, await account(pool, request)),
  );
  app.get("/api/workers/jobs", async (request) =>
    listJobs(pool, await account(pool, request)),
  );
  app.post<JsonRoute>("/api/workers/jobs", async (request, reply) => {
    const result = await requestJob(
      pool,
      request.body,
      await account(pool, request),
    );
    reply.code(result.created ? 201 : 200);
    return result.job;
  });
};
