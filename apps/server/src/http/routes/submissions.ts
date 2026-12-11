import type { FastifyPluginAsync } from "fastify";
import { reportVideo, resolveVideoReports } from "@/modules/catalog/changes.js";
import { readOpenReports } from "@/modules/catalog/read.js";
import { fail } from "@/modules/catalog/model.js";
import { expandLink, submitLinks } from "@/modules/submissions/service.js";
import { account, accountOrKey } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

/**
 * 注册收录与报错路由（docs/redesign.md §5、§4）
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池、B 站读取）
 */
export const submissionRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, readers },
) => {
  // 收录视频链接：读取详情、匹配歌曲、自动标签后写入
  app.post<JsonRoute>("/api/submissions", async (request) =>
    submitLinks(
      pool,
      request.body,
      await accountOrKey(pool, request),
      readers,
      request.signal,
    ),
  );

  // 展开合集 / 收藏夹 / UP 主链接的一页
  app.post<JsonRoute>("/api/submissions/expand", async (request) =>
    expandLink(
      request.body,
      await accountOrKey(pool, request),
      readers,
      request.signal,
    ),
  );

  // 所有登录账号都可以提交报错。
  app.post<JsonRoute>("/api/reports", async (request) => {
    const actor = await account(pool, request).catch((error) => {
      if ((error as { status?: number }).status === 401)
        throw fail(401, "请先登录后再报错");
      throw error;
    });
    return reportVideo(pool, request.body, actor);
  });

  // 处理报错：已解决或忽略（管理员）
  app.post<JsonRoute>("/api/reports/resolve", async (request) =>
    resolveVideoReports(pool, request.body, await account(pool, request)),
  );

  // 未处理的报错
  app.get("/api/reports", async (request) =>
    readOpenReports(pool, await account(pool, request)),
  );
};
