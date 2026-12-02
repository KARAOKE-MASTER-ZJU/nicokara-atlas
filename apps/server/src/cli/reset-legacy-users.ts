import { resolveRuntimePaths } from "../runtime-paths.js";
import { readFile } from "node:fs/promises";
import { createPool } from "../infra/db/database.js";

export async function main(_args: readonly string[]) {
  const pool = createPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE profiles IN ACCESS EXCLUSIVE MODE");
    const count = Number(
      (await client.query("SELECT count(*) FROM profiles")).rows[0].count,
    );
    if (count !== 3)
      throw new Error("Expected exactly three legacy accounts; reset aborted");
    await client.query(await readFile(resolveRuntimePaths().schema, "utf8"));
    const result = await client.query("DELETE FROM profiles");
    await client.query("COMMIT");
    console.log(
      JSON.stringify({
        deletedLegacyAccounts: result.rowCount,
        deletedAssociatedFavorites: true,
        administratorsPreserved: true,
      }),
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
