import type { FastifyPluginAsync } from "fastify";
import {
  controlSchedule,
  listSchedules,
  saveSchedule,
} from "@/modules/schedules/service.js";
import { account } from "@/http/request.js";
import type { ApiOptions, JsonRoute } from "@/http/request.js";

/**
 * 注册定时调度任务的查询、保存与启停控制路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池）
 */
export const scheduleRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool },
) => {
  // 查询全部定时调度任务配置与状态
  app.get("/api/schedules", async (request) => {
    await account(pool, request);
    return listSchedules(pool);
  });
  // 保存调度配置，或执行立即触发/启停等控制动作
  app.post<JsonRoute>("/api/schedules", async (request) => {
    const actor = await account(pool, request);
    const input = request.body;
    return input.action && input.action !== "save"
      ? controlSchedule(pool, input, actor)
      : saveSchedule(pool, input, actor);
  });
};
