import { readAllSubscriptions } from "./repository.js";
import { createPool } from "../../../infra/db/database.js";
import { refreshSubscriptionInfo } from "./info.js";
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

if (import.meta.main) await main(process.argv.slice(2));
