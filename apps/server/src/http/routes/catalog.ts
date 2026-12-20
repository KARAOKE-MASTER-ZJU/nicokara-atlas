import type { FastifyPluginAsync } from "fastify";
import { readCatalogDelta } from "@/modules/catalog/delta.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import { readReviewQueue, readExcluded } from "@/modules/catalog/review.js";
import {
  publicCatalogReader,
  readCatalog,
  readHistory,
} from "@/modules/catalog/read.js";
import { requireEditor } from "@/modules/catalog/model.js";
import { requireKeyAction } from "@/modules/keys/permissions.js";
import { adminAudit } from "@/modules/catalog/admin-audit.js";
import { revertBatch } from "@/modules/catalog/revert.js";
import { account, accountOrKey, queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

type RecordRoute = JsonRoute & { Params: { id: string } };

/**
 * 注册曲库读取、按条写入、批量写入与操作历史路由（docs/redesign.md §8）
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const catalogRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, deltaMaxChanges },
) => {
  // 公开曲库可直接读取，编辑者可以取回含待审核和已排除项的全量曲库。
  const publicCatalog = publicCatalogReader(pool);
  app.get<QueryRoute>("/api/library", async (request, reply) => {
    const all = queryValue(request.query, "all") === "1";
    if (all) {
      reply.header("Cache-Control", "no-store");
      const actor = await accountOrKey(pool, request);
      requireEditor(actor);
      requireKeyAction(actor, "readFullCatalog");
      return readCatalog(pool, true);
    }
    const { etag, json } = await publicCatalog(
      request.headers["if-none-match"],
    );
    reply.header("Cache-Control", "no-cache").header("ETag", etag);
    if (json === undefined) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(json);
  });

  app.get<QueryRoute>("/api/library/delta", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return readCatalogDelta(
      pool,
      deltaMaxChanges,
      queryValue(request.query, "since"),
      queryValue(request.query, "epoch"),
      queryValue(request.query, "uploadersSince"),
    );
  });

  app.get("/api/review/queue", async (request) => {
    requireEditor(await account(pool, request));
    return readReviewQueue(pool);
  });
  app.get<QueryRoute>("/api/review/excluded", async (request) => {
    requireEditor(await account(pool, request));
    return readExcluded(
      pool,
      queryValue(request.query, "kind"),
      queryValue(request.query, "q") ?? "",
      queryValue(request.query, "after"),
    );
  });

  // 一批修改在同一个事务中执行，网页编辑模式保存时使用
  app.post<JsonRoute>("/api/changes", async (request) =>
    applyChanges(pool, request.body.changes, await accountOrKey(pool, request)),
  );

  // 按条增删改：每个请求等同于只含一条修改的批量写入
  for (const [entity, path] of [
    ["song", "/api/songs"],
    ["video", "/api/videos"],
    ["category", "/api/categories"],
  ] as const) {
    app.post<JsonRoute>(path, async (request, reply) => {
      const { id, ...data } = request.body;
      const result = await applyChanges(
        pool,
        [{ type: entity + ".create", id, data }],
        await accountOrKey(pool, request),
      );
      reply.code(201);
      return result;
    });
    app.patch<RecordRoute>(path + "/:id", async (request) => {
      const { expected, ...data } = request.body;
      return applyChanges(
        pool,
        [{ type: entity + ".update", id: request.params.id, expected, data }],
        await accountOrKey(pool, request),
      );
    });
    app.delete<RecordRoute>(path + "/:id", async (request) =>
      applyChanges(
        pool,
        [
          {
            type: entity + ".delete",
            id: request.params.id,
            expected: request.body?.expected,
          },
        ],
        await accountOrKey(pool, request),
      ),
    );
  }

  // 查看一条记录的操作历史
  app.get<QueryRoute>("/api/audit", async (request) =>
    readHistory(
      pool,
      queryValue(request.query, "entity"),
      queryValue(request.query, "id"),
      await account(pool, request),
    ),
  );

  app.get<QueryRoute>("/api/admin/audit", async (request) =>
    adminAudit(pool, request.query, await account(pool, request)),
  );
  app.post<JsonRoute>("/api/admin/revert", async (request) =>
    revertBatch(pool, request.body, await account(pool, request)),
  );
};
