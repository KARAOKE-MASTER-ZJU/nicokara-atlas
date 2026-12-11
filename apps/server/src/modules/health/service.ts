import { checkDatabase } from "@/infra/db/database.js";
import type { DatabaseQuery } from "@/infra/db/database.js";

/**
 * 探测 PostgreSQL 连通性并返回服务健康状态，数据库异常时直接抛错
 * @param db 数据库查询对象
 * @param readOnly 服务当前是否处于只读模式
 * @returns 包含服务名、存储类型与只读状态的健康检查结果
 */
export async function readHealth(db: DatabaseQuery, readOnly: boolean) {
  await checkDatabase(db);
  return {
    service: "nicokara-atlas",
    success: true,
    storage: "ecs-postgresql",
    readOnly,
  };
}
