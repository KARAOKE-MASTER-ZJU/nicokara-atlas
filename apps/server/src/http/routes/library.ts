import type { FastifyPluginAsync } from "fastify";
import {
  readLibrary,
  readLibraryUpdate,
  readLibraryVersion,
} from "@/modules/library/read.js";
import { saveLibrary, saveLibraryChanges } from "@/modules/library/write.js";
import { account, queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

/**
 * 注册曲库读取（全量/增量/历史版本）、全量覆盖写入与增量补丁写入路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const libraryRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 读取曲库：传 version 需鉴权并读历史快照；传 since 读增量变更；默认读最新全量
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
  // 乐观锁全量覆盖保存曲库（校验 expectedVersion）
  app.put<JsonRoute>("/api/library", async (request) => {
    const actor = await account(pool, request);
    return saveLibrary(
      pool,
      request.body.data,
      request.body.expectedVersion,
      actor,
    );
  });
  // 基于 baseVersion 提交增量曲库变更（支持 compact 精简响应）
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
