import type { FastifyPluginAsync } from "fastify";
import { readHealth } from "../../domains/health/service.js";
import type { ApiOptions } from "../request.js";

export const healthRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, readOnly },
) => {
  app.get("/api/health", async () => readHealth(pool, readOnly));
};
