import type { FastifyPluginAsync } from "fastify";
import { deleteFinishedTasks } from "@/infra/jobs/history.js";
import {
  createVocalJob,
  listVocalJobs,
  cancelVocalJob,
  setVocalJobPaused,
} from "@/modules/vocal/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

/**
 * 注册人声检测任务的查询、控制与创建路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const vocalRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 查询人声检测任务列表
  app.get("/api/vocal-jobs", async (request) => {
    await account(pool, request);
    return listVocalJobs(pool);
  });
  // 清理、暂停/恢复、取消或新建人声检测异步任务
  app.post<JsonRoute>("/api/vocal-jobs", async (request, reply) => {
    const actor = await account(pool, request);
    const input = request.body;
    if (input.action === "dismiss")
      return deleteFinishedTasks(pool, "vocal", input.ids || [input.id]);
    if (input.action === "pause" || input.action === "resume")
      return setVocalJobPaused(pool, input.id, input.action === "pause");
    if (input.action === "cancel") return cancelVocalJob(pool, input.id);
    // 新建检测任务交由独立 vocal worker 消费，返回 202
    reply.code(202);
    return createVocalJob(pool, input.videoIds, actor, {
      relabel: input.relabel === true,
      requestId: input.requestId,
    });
  });
};
