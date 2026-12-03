import type { FastifyPluginAsync } from "fastify";
import { readHealth } from "@/modules/health/service.js";
import type { ApiOptions } from "@/http/request.js";

/**
 * 注册服务健康检查路由
 * @param app Fastify 实例
 * @param options 路由共享依赖（数据库连接池与只读状态）
 */
export const healthRoutes: FastifyPluginAsync<ApiOptions> = async (
  app,
  { pool, readOnly },
) => {
  // 返回数据库连接状态、只读开关及基础运行指标
  app.get("/api/health", async () => readHealth(pool, readOnly));
};
