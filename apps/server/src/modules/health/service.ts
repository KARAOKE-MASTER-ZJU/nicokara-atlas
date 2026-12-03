import { checkDatabase } from "@/infra/db/database.js";
import type { DatabaseQuery } from "@/infra/db/database.js";

/** 实际查询 PostgreSQL，再报告服务是否以只读模式运行。数据库检查失败时直接抛错，供部署健康检查判断。 */
export async function readHealth(db: DatabaseQuery, readOnly: boolean) {
  await checkDatabase(db);
  return {
    service: "nicokara-atlas",
    success: true,
    storage: "ecs-postgresql",
    readOnly,
  };
}
