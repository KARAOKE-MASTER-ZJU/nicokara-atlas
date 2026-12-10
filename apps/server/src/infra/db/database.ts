import pg from "pg";
import type { Pool, PoolClient } from "pg";

// 数据库查询接口类型，要求有 query 方法
export type DatabaseQuery = Pick<Pool, "query">;

/**
 * 创建数据库连接池
 * @param connectionString 数据库连接字符串
 * @returns 数据库连接池实例
 */
export function createPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return new pg.Pool({
    connectionString,
    max: 8, // 最大连接数
    idleTimeoutMillis: 30000, // 空闲连接 30 秒后回收
    connectionTimeoutMillis: 5000, // 建立连接超时时间 5 秒
  });
}

/**
 * 在单个数据库事务中执行回调，成功时提交，抛错时回滚并释放连接
 * @param pool 数据库连接池（需提供 connect 方法）
 * @param operation 在事务连接上执行的业务逻辑，共用事务与行锁
 * @returns 业务回调的返回值
 */
export async function transaction<T>(
  pool: Pick<Pool, "connect">,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    return await transactionOnClient(client, operation);
  } finally {
    client.release();
  }
}

/** 在已借出的连接上运行一个事务；由调用方决定何时释放连接。 */
export async function transactionOnClient<T>(
  client: PoolClient,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * 探测数据库连接是否可用
 * @param db 数据库查询对象
 */
export async function checkDatabase(db: DatabaseQuery) {
  await db.query("SELECT 1");
}
