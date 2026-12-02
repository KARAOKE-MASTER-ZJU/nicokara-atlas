import { createPool } from "../../../infra/db/database.js";
import { refreshSubscriptionInfo } from "../../../domains/schedules/subscription-info.js";
export async function main(_args: readonly string[]) {
  const pool = createPool();
  try {
    const rows = (
      await pool.query<Parameters<typeof refreshSubscriptionInfo>[1]>(
        "SELECT id,config FROM scheduled_tasks WHERE kind='subscription' ORDER BY created_at",
      )
    ).rows;
    for (const row of rows)
      console.log(JSON.stringify(await refreshSubscriptionInfo(pool, row)));
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
