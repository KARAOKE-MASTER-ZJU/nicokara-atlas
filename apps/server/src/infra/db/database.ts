import pg from "pg";
import type { Pool, PoolClient } from "pg";

export type DatabaseQuery = Pick<Pool, "query">;

export function createPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return new pg.Pool({
    connectionString,
    max: 8,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}

/** 把同一条数据库连接交给回调。回调内的查询共用事务和行锁，成功一起提交，抛错一起回滚。 */
export async function transaction<T>(
  pool: Pick<Pool, "connect">,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabase(db: DatabaseQuery) {
  await db.query("SELECT 1");
}
