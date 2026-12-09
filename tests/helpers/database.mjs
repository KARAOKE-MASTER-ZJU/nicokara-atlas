import { PGlite } from "@electric-sql/pglite";
import { readSchema } from "./schema.mjs";

/** 建立有站内 ID 的歌曲，用于收藏与账号检查。 */
export async function seedSongs(db, ids) {
  await db.query(
    "INSERT INTO songs(id,title) SELECT id,id FROM unnest($1::text[]) AS items(id)",
    [ids],
  );
}

/**
 * 打开一个内存 PostgreSQL（PGlite）并执行整份 schema.sql，
 * 返回只占一条连接的 pool 替身，供离线测试检查真实的 SQL 行为
 */
export async function openTestDatabase() {
  const db = new PGlite();
  await db.exec(await readSchema());
  const query = async (sql, args) =>
    args ? db.query(sql, args) : ((await db.exec(sql)).at(-1) ?? { rows: [] });
  // PGlite 只有一个数据库会话。事务持有连接时，其他请求的查询也要等它释放。
  let available = Promise.resolve();
  async function connect() {
    const previous = available;
    const { promise, resolve: release } = Promise.withResolvers();
    available = promise;
    await previous;
    return { query, release };
  }

  return {
    connect,
    async query(sql, args) {
      const client = await connect();
      try {
        return await client.query(sql, args);
      } finally {
        client.release();
      }
    },
    end: () => db.close(),
  };
}
