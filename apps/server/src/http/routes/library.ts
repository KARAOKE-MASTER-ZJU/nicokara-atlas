import type { FastifyPluginAsync } from "fastify";
import {
  readLibrary,
  readLibraryUpdate,
  readLibraryVersion,
} from "../../modules/library/read.js";
import {
  saveLibrary,
  saveLibraryChanges,
} from "../../modules/library/write.js";
import { account, queryValue } from "../request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "../request.js";

export const libraryRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get<QueryRoute>("/api/library", async (request) => {
    const version = queryValue(request.query, "version");
    if (version !== undefined) {
      await account(pool, request);
      return readLibraryVersion(pool, version);
    }
    const since = queryValue(request.query, "since");
    return since !== undefined
      ? readLibraryUpdate(pool, since)
      : readLibrary(pool);
  });
  app.put<JsonRoute>("/api/library", async (request) => {
    const actor = await account(pool, request);
    return saveLibrary(
      pool,
      request.body.data,
      request.body.expectedVersion,
      actor,
    );
  });
  app.patch<JsonRoute>("/api/library", async (request) => {
    const actor = await account(pool, request);
    const { changes, compact, baseVersion } = request.body;
    return saveLibraryChanges(pool, changes, {
      compact: compact === true,
      baseVersion,
      actor,
    });
  });
};
