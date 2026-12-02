import type { FastifyPluginAsync } from "fastify";
import { deleteFinishedTasks } from "../../domains/tasks/history.js";
import {
  createVocalJob,
  listVocalJobs,
  cancelVocalJob,
  setVocalJobPaused,
} from "../../domains/vocal/service.js";
import { account } from "../request.js";
import type { ApiOptions, JsonRoute } from "../request.js";

export const vocalRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get("/api/vocal-jobs", async (request) => {
    await account(pool, request);
    return listVocalJobs(pool);
  });
  app.post<JsonRoute>("/api/vocal-jobs", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "vocal", input.ids || [input.id]);
    if (input.action === "pause" || input.action === "resume")
      return setVocalJobPaused(pool, input.id, input.action === "pause");
    if (input.action === "cancel") return cancelVocalJob(pool, input.id);
    reply.code(202);
    return createVocalJob(pool, input.videoIds, actor, {
      relabel: input.relabel === true,
      requestId: input.requestId,
    });
  });
};
