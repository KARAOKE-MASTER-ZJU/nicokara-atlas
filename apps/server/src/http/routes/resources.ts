import type { FastifyPluginAsync } from "fastify";
import {
  createResourceCheck,
  listResourceChecks,
  cancelResourceCheck,
  setResourceCheckPaused,
} from "@/modules/resources/checks/service.js";
import { createResourceJob } from "@/modules/resources/search/submit.js";
import {
  latestResourceJob,
  cancelResourceJob,
  setResourceJobPaused,
} from "@/modules/resources/queue/control.js";
import { createImportJob } from "@/modules/resources/imports/source.js";
import { createManualImportJob } from "@/modules/resources/imports/manual.js";
import {
  listImportReviews,
  resolveImportReview,
} from "@/modules/resources/imports/reviews.js";
import { deleteFinishedTasks } from "@/infra/jobs/history.js";
import { account, queryValue } from "@/http/request.js";
import type { ApiOptions, JsonRoute, QueryRoute } from "@/http/request.js";

/**
 * 注册资源检索/导入任务、导入审核与资源可用性检查相关路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const resourceRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 查询最新资源任务状态
  app.get("/api/resource-jobs", async () => latestResourceJob(pool));
  // 控制或新建资源任务（清理已完成记录、取消/暂停/恢复，或创建手动导入/来源导入/曲目检索任务）
  app.post<JsonRoute>("/api/resource-jobs", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "resource", input.ids || [input.id]);
    if (input.action === "cancel") return cancelResourceJob(pool, input.id);
    if (input.action === "pause" || input.action === "resume")
      return setResourceJobPaused(pool, input.id, input.action === "pause");
    // 新建异步后台任务统一返回 202
    reply.code(202);
    if (input.manualImport)
      return createManualImportJob(
        pool,
        input.manualImport,
        actor,
        input.requestId,
      );
    if (input.source) return createImportJob(pool, input.source, actor);
    return createResourceJob(pool, input.trackIds, actor, input.requestId);
  });
  // 分页查询待处理的导入审核项
  app.get<QueryRoute>("/api/import-reviews", async (request) => {
    await account(pool, request);
    return listImportReviews(pool, queryValue(request.query, "page") || 1);
  });
  // 提交导入审核处理结果
  app.post<JsonRoute>("/api/import-reviews", async (request) =>
    resolveImportReview(pool, request.body, await account(pool, request)),
  );
  // 查询资源有效性检查任务列表
  app.get("/api/resource-checks", async (request) => {
    await account(pool, request);
    return listResourceChecks(pool);
  });
  // 控制或新建资源有效性检查任务
  app.post<JsonRoute>("/api/resource-checks", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "check", input.ids || [input.id]);
    if (input.action === "pause" || input.action === "resume")
      return setResourceCheckPaused(pool, input.id, input.action === "pause");
    if (input.action === "cancel") return cancelResourceCheck(pool, input.id);
    reply.code(201);
    return createResourceCheck(pool, input.videoIds, actor, input.requestId);
  });
};
