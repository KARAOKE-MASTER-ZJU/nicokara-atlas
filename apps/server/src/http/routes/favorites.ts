import type { FastifyPluginAsync } from "fastify";
import { userSession } from "@/modules/accounts/service.js";
import {
  changeFavoriteCollections,
  listFavoriteCollections,
  setFavoritesBatch,
} from "@/modules/favorites/service.js";
import {
  listResourcePreferences,
  setResourcePreference,
} from "@/modules/favorites/preferences.js";
import { listFavoriteItems } from "@/modules/favorites/repository.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";
import { badRequest } from "@/http/response.js";
import { readToken } from "@/http/session.js";

/**
 * 注册用户资源偏好、收藏夹与单曲收藏相关路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const favoriteRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 读取当前账号的资源偏好设置（普通用户与管理员均可使用）
  app.get("/api/resource-preferences", async (request) =>
    listResourcePreferences(pool, (await account(pool, request)).id),
  );
  // 保存当前账号的资源偏好设置
  app.post<JsonRoute>("/api/resource-preferences", async (request) =>
    setResourcePreference(
      pool,
      (await account(pool, request)).id,
      request.body,
    ),
  );
  // 批量收藏或取消收藏曲目
  app.post<JsonRoute>("/api/favorites/batch", async ({ headers, body }) => {
    const user = await userSession(pool, readToken(headers));
    return setFavoritesBatch(pool, user.id, body.itemIds, body.enabled);
  });
  // 查询当前用户的自定义收藏夹列表
  app.get("/api/favorite-collections", async ({ headers }) =>
    listFavoriteCollections(
      pool,
      (await userSession(pool, readToken(headers))).id,
    ),
  );
  // 创建、更新、删除或调整收藏夹内容
  app.post<JsonRoute>("/api/favorite-collections", async ({ headers, body }) =>
    changeFavoriteCollections(
      pool,
      (await userSession(pool, readToken(headers))).id,
      body,
    ),
  );
  // 查询当前用户的收藏曲目列表
  app.get("/api/favorites", async ({ headers }) =>
    listFavoriteItems(pool, (await userSession(pool, readToken(headers))).id),
  );
  // 单个曲目的收藏或取消收藏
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
