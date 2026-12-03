import { readAllSubscriptions } from "./repository.js";
import { createPool } from "@/infra/db/database.js";
import { refreshSubscriptionInfo } from "./info.js";
/**
 * 命令行入口：遍历全部订阅任务并逐条刷新来源元信息，输出 JSON 结果到标准输出
 * @param _args 命令行参数（未使用）
 */
export async function main(_args: readonly string[]) {
  const pool = createPool();
  try {
    const { rows } = await readAllSubscriptions(pool);
    for (const row of rows)
      console.log(JSON.stringify(await refreshSubscriptionInfo(pool, row)));
  } finally {
    await pool.end();
  }
}

// 作为独立脚本直接运行时触发批量刷新
if (import.meta.main) await main(process.argv.slice(2));
