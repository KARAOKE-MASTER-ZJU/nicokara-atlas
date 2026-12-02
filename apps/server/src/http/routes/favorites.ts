import type { FastifyPluginAsync } from "fastify";
import { userSession } from "../../modules/accounts/service.js";
import {
  changeFavoriteCollections,
  listFavoriteCollections,
  setFavoritesBatch,
} from "../../modules/favorites/service.js";
import {
  listResourcePreferences,
  setResourcePreference,
} from "../../modules/favorites/preferences.js";
import { listFavoriteItems } from "../../modules/favorites/repository.js";
import { account } from "../request.js";
import type { ApiOptions, JsonRoute } from "../request.js";
import { badRequest } from "../response.js";
import { readToken } from "../session.js";

export const favoriteRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get("/api/resource-preferences", async (request) =>
    listResourcePreferences(pool, (await account(pool, request)).id),
  );
  app.post<JsonRoute>("/api/resource-preferences", async (request) =>
    setResourcePreference(
      pool,
      (await account(pool, request)).id,
      request.body,
    ),
  );
  app.post<JsonRoute>("/api/favorites/batch", async ({ headers, body }) => {
    const user = await userSession(pool, readToken(headers));
    return setFavoritesBatch(pool, user.id, body.itemIds, body.enabled);
  });
  app.get("/api/favorite-collections", async ({ headers }) =>
    listFavoriteCollections(
      pool,
      (await userSession(pool, readToken(headers))).id,
    ),
  );
  app.post<JsonRoute>("/api/favorite-collections", async ({ headers, body }) =>
    changeFavoriteCollections(
      pool,
      (await userSession(pool, readToken(headers))).id,
      body,
    ),
  );
  app.get("/api/favorites", async ({ headers }) =>
    listFavoriteItems(pool, (await userSession(pool, readToken(headers))).id),
  );
  app.post<JsonRoute>("/api/favorites", async ({ headers, body }) => {
    const user = await userSession(pool, readToken(headers));
    if (
      typeof body.itemId !== "string" ||
      !body.itemId ||
      body.itemId.length > 256 ||
      typeof body.enabled !== "boolean"
    )
      throw badRequest("收藏参数格式不正确");
    await setFavoritesBatch(pool, user.id, [body.itemId], body.enabled);
    return { success: true };
  });
};
