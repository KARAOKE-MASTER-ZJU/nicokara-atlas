import type { FastifyPluginAsync } from "fastify";
import { createKtvClient } from "@/modules/ktv/client.js";
import {
  createKtvBatch,
  readKtvBatch,
  resumeKtvBatch,
} from "@/modules/ktv/batch-service.js";
import { queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

export const ktvRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, ktv = createKtvClient(), rateLimit },
) => {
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
    };
  });
  app.post<JsonRoute>("/api/ktv/song", async ({ body }) => ktv.add(body));
  app.post<JsonRoute>("/api/ktv/batches", async ({ body }, reply) => {
    reply.code(202);
    return body.action === "resume"
      ? resumeKtvBatch(pool, body)
      : createKtvBatch(pool, body, ktv);
  });
  app.get<QueryRoute>("/api/ktv/batches", async (request) => {
    rateLimit(request.headers, request.routeOptions.url!, 120);
    return readKtvBatch(pool, queryValue(request.query, "id") ?? null);
  });
};
