import type { FastifyPluginAsync } from "fastify";
import {
  createResourceCheck,
  listResourceChecks,
  cancelResourceCheck,
  setResourceCheckPaused,
} from "../../domains/resources/check-service.js";
import {
  createResourceJob,
  latestResourceJob,
  cancelResourceJob,
  setResourceJobPaused,
} from "../../domains/resources/search-service.js";
import {
  createImportJob,
  createManualImportJob,
  listImportReviews,
  resolveImportReview,
} from "../../domains/resources/import-service.js";
import { deleteFinishedTasks } from "../../domains/tasks/history.js";
import { account, queryValue } from "../request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "../request.js";

export const resourceRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get("/api/resource-jobs", async () => latestResourceJob(pool));
  app.post<JsonRoute>("/api/resource-jobs", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "resource", input.ids || [input.id]);
    if (input.action === "cancel") return cancelResourceJob(pool, input.id);
    if (input.action === "pause" || input.action === "resume")
      return setResourceJobPaused(pool, input.id, input.action === "pause");
    reply.code(202);
    if (input.manualImport)
      return createManualImportJob(
        pool,
        input.manualImport,
        actor,
        input.requestId,
      );
    if (input.source) return createImportJob(pool, input.source, actor);
    return createResourceJob(pool, input.trackIds, actor, input.requestId);
  });
  app.get<QueryRoute>("/api/import-reviews", async (request) => {
    await account(pool, request);
    return listImportReviews(pool, queryValue(request.query, "page") || 1);
  });
  app.post<JsonRoute>("/api/import-reviews", async (request) =>
    resolveImportReview(pool, request.body, await account(pool, request)),
  );
  app.get("/api/resource-checks", async (request) => {
    await account(pool, request);
    return listResourceChecks(pool);
  });
  app.post<JsonRoute>("/api/resource-checks", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "check", input.ids || [input.id]);
    if (input.action === "pause" || input.action === "resume")
      return setResourceCheckPaused(pool, input.id, input.action === "pause");
    if (input.action === "cancel") return cancelResourceCheck(pool, input.id);
    reply.code(201);
    return createResourceCheck(pool, input.videoIds, actor, input.requestId);
  });
};
