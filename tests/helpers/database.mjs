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

/** 把一个 PGlite 库包成服务端用的连接池。 */
function poolOf(db) {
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

/** 创建只占一个 PGlite 会话的空库，供迁移检查使用。 */
export function createTestPool() {
  return poolOf(new PGlite());
}

// 新建一个库要几百毫秒，而迁移结果对每条测试都一样：每个测试文件只建一次，存成数据目录。
let migrated;
function migratedDataDir() {
  migrated ??= (async () => {
    const db = new PGlite();
    try {
      await migrateDatabase(poolOf(db));
      return await db.dumpDataDir("none");
    } finally {
      await db.close();
    }
  })();
  return migrated;
}

/** 用服务启动时的迁移入口建好曲库，再交给领域和 API 检查。每次调用得到一个独立的库。 */
export async function openTestDatabase() {
  return poolOf(new PGlite({ loadDataDir: await migratedDataDir() }));
}
