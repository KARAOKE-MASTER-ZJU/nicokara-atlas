import { PGlite } from "@electric-sql/pglite";
import { migrateDatabase } from "#atlas-server/dist/infra/db/migrations.js";

/** 让测试账号以已绑定的普通用户身份编辑曲库。 */
export async function bindTestAccount(db, username, mid = "101") {
  await db.query(
    "INSERT INTO bilibili_bindings(profile_id,mid,name) SELECT id,$2,username FROM profiles WHERE username=$1",
    [username, mid],
  );
}

/** 建立有站内 ID 的歌曲，用于收藏与账号检查。 */
export async function seedSongs(db, ids) {
  await db.query(
    "INSERT INTO songs(id,title) SELECT id,id FROM unnest($1::text[]) AS items(id)",
    [ids],
  );
}

/** 创建只占一个 PGlite 会话的空库，供迁移检查或曲库测试使用。 */
export function createTestPool() {
  const db = new PGlite();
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

/** 用服务启动时的迁移入口建好曲库，再交给领域和 API 检查。 */
export async function openTestDatabase() {
  const pool = createTestPool();
  try {
    await migrateDatabase(pool);
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}
