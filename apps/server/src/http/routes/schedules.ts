import type { FastifyPluginAsync } from "fastify";
import {
  controlSchedule,
  listSchedules,
  saveSchedule,
} from "@/modules/schedules/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

export const scheduleRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get("/api/schedules", async (request) => {
    await account(pool, request);
    return listSchedules(pool);
  });
  app.post<JsonRoute>("/api/schedules", async (request) => {
    const actor = await account(pool, request);
    const input = request.body;
    return input.action && input.action !== "save"
      ? controlSchedule(pool, input, actor)
      : saveSchedule(pool, input, actor);
  });
};
