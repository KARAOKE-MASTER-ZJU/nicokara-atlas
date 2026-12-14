import type { FastifyPluginAsync } from "fastify";
import {
  applyCatalog,
  discardCatalog,
  listSources,
  knownRefs,
  readCatalogPreview,
  receiveCatalog,
  setReviewIgnored,
  runSource,
  updateSource,
} from "@/modules/importer/service.js";
import { account, queryValue, accountOrKey } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

type IdRoute = { Params: { id: string }; Body: Record<string, unknown> };

/**
 * 注册企划导入路由（docs/importer.md §4.3–4.5）：采集计划、目录预览与导入
 */
export const importerRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  app.get("/api/import/sources", async (request) =>
    listSources(pool, await account(pool, request)),
  );
  app.patch<IdRoute>("/api/import/sources/:id", async (request) =>
    updateSource(
      pool,
      request.params.id,
      request.body,
      await account(pool, request),
    ),
  );
  // 立即采集：建一个任务交给导入程序
  app.post<IdRoute>("/api/import/sources/:id/run", async (request, reply) => {
    reply.code(202);
    return runSource(pool, request.params.id, await account(pool, request));
  });
  for (const method of ["PUT", "DELETE"] as const) {
    app.route<IdRoute>({
      method,
      url: "/api/import/sources/:id/ignored",
      async handler(request, reply) {
        await setReviewIgnored(
          pool,
          request.params.id,
          request.body,
          method === "PUT",
          await account(pool, request),
        );
        return reply.code(204).send();
      },
    });
  }
  // 本站已有的外部编号（导入程序只读新歌的详情）
  app.get<QueryRoute>("/api/import/known", async (request) =>
    knownRefs(
      pool,
      queryValue(request.query, "prefix"),
      await accountOrKey(pool, request),
    ),
  );
  // 导入程序交目录
  app.post<JsonRoute>("/api/import/catalogs", async (request) =>
    receiveCatalog(pool, request.body, await accountOrKey(pool, request)),
  );
  app.get<IdRoute>("/api/import/catalogs/:id", async (request) =>
    readCatalogPreview(pool, request.params.id, await account(pool, request)),
  );
  app.post<IdRoute>("/api/import/catalogs/:id/apply", async (request) =>
    applyCatalog(pool, request.params.id, await account(pool, request)),
  );
  app.post<IdRoute>("/api/import/catalogs/:id/discard", async (request) =>
    discardCatalog(pool, request.params.id, await account(pool, request)),
  );
};
