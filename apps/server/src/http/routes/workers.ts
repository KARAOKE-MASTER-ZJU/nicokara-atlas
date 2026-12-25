import type { FastifyPluginAsync } from "fastify";
import { createKey, revokeKey } from "@/modules/keys/service.js";
import {
  claimJob,
  heartbeat,
  listJobs,
  listWorkers,
  reportJob,
  requestJob,
  stopJob,
} from "@/modules/workers/service.js";
import { readVocalCandidates } from "@/modules/workers/vocal.js";
import {
  deleteStorage,
  readStorage,
  writeStorage,
} from "@/modules/keys/storage.js";
import { transaction } from "@/infra/db/database.js";
import { account, accountOrKey } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

type IdRoute = { Params: { id: string }; Body: Record<string, unknown> };

/**
 * 注册 API Key 与外部工作程序路由（docs/importer.md §4.1、§4.2）
 */
export const workerRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 添加 / 吊销工作程序（一个 API Key 一个工作程序，管理员）
  app.post<JsonRoute>("/api/keys", async (request, reply) => {
    reply.code(201);
    return createKey(pool, request.body, await account(pool, request));
  });
  app.delete<IdRoute>("/api/keys/:id", async (request) =>
    revokeKey(pool, request.params.id, await account(pool, request)),
  );

  // 工作程序（用自己的 API Key）：心跳、领任务、报进度 / 结束
  app.post<JsonRoute>("/api/workers/heartbeat", async (request) =>
    heartbeat(pool, request.body, await accountOrKey(pool, request)),
  );
  app.post("/api/workers/jobs/claim", async (request, reply) => {
    const job = await claimJob(pool, await accountOrKey(pool, request));
    if (!job) return reply.code(204).send();
    return job;
  });
  app.patch<IdRoute>("/api/workers/jobs/:id", async (request) => {
    const actor = await accountOrKey(pool, request);
    // 核对和写入在同一个事务里，刚被取消的任务不会又写成完成或失败
    return transaction(pool, (client) =>
      reportJob(client, request.params.id, request.body, actor),
    );
  });

  // 人声检测程序：只读待检测资源，不再每轮拉整份曲库
  app.get("/api/workers/vocal/candidates", async (request) =>
    readVocalCandidates(pool, await accountOrKey(pool, request)),
  );

  // 管理员：已登记的工作程序、任务，手动建任务与取消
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
  app.post<IdRoute>("/api/workers/jobs/:id/stop", async (request) =>
    stopJob(pool, request.params.id, await account(pool, request)),
  );

  // 工作程序自己的存储（每个 Key 一块，只能用 Key 读写）
  type NameRoute = { Params: { name: string }; Body: Record<string, unknown> };
  app.get<NameRoute>("/api/workers/storage/:name", async (request) =>
    readStorage(pool, request.params.name, await accountOrKey(pool, request)),
  );
  app.put<NameRoute>("/api/workers/storage/:name", async (request) =>
    writeStorage(
      pool,
      request.params.name,
      request.body,
      await accountOrKey(pool, request),
    ),
  );
  app.delete<NameRoute>("/api/workers/storage/:name", async (request) =>
    deleteStorage(pool, request.params.name, await accountOrKey(pool, request)),
  );
};
