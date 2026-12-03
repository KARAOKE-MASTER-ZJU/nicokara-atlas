import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { LibraryRow } from "./model.js";

// 曲库历史快照保留策略：上限 100 份或 256MB，后台任务每 600 秒最多归档一次
export const historyPolicy = {
  maxSnapshots: 100,
  maxBytes: 256 * 1024 * 1024,
  backgroundIntervalSeconds: 600,
};

// 曲库历史表按保存时间倒序查询的索引 SQL
export const historySchema = `CREATE INDEX IF NOT EXISTS library_history_saved_at ON library_history(saved_at DESC,version);`;

/**
 * 按修订号查询已归档的历史曲库快照
 * @param db 数据库查询对象
 * @param version 目标修订号
 * @returns 对应的历史快照，不存在时返回 undefined
 */
export async function readArchived(
  db: DatabaseQuery,
  version: string | null,
): Promise<LibraryRow | undefined> {
  return (
    await db.query<LibraryRow>(
      "SELECT data, version FROM library_history WHERE version = $1",
      [version],
    )
  ).rows[0];
}

/**
 * 归档前台人工保存前的曲库快照，同一版本已存在时跳过
 * @param client 事务内的数据库连接
 * @param current 当前待替换的曲库快照
 */
export async function archiveManualSnapshot(
  client: PoolClient,
  current: LibraryRow,
): Promise<void> {
  await client.query(
    "INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [current.version, current.data],
  );
}

/**
 * 后台任务持有曲库行锁时按时间间隔限频归档，在库内直接复制 JSONB 避免回传大对象
 * @param client 事务内的数据库连接
 * @param version 当前待归档的修订号
 */
export async function archiveBackgroundSnapshot(
  client: PoolClient,
  version: string,
): Promise<void> {
  // 仅当最近 backgroundIntervalSeconds 秒内无新归档时，才在数据库内复制当前主曲库
  await client.query(
    `INSERT INTO library_history(version,data)
     SELECT version,data FROM library_state WHERE id='main' AND version=$1
     AND NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at>now()-($2*interval '1 second'))
     ON CONFLICT DO NOTHING`,
    [version, historyPolicy.backgroundIntervalSeconds],
  );
}

/**
 * 按保存时间从新到旧清理超出条数或总字节数上限的历史快照，始终保留最新一份
 * @param pool 数据库连接池
 * @returns 本次删除的历史快照条数；未抢到清理锁时返回 0
 */
export async function pruneHistory(pool: Pool) {
  return transaction(pool, async (client) => {
    // 清理属尽力而为操作：设 30 秒超时并通过事务级咨询锁保证多进程同时只跑一个清理任务
    await client.query("SET LOCAL statement_timeout = '30s'");
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(742916) AS locked",
    );
    if (!lock.rows[0]?.locked) return 0;
    // 按时间倒序计算序号与累计体积，保留第 1 份（即使单份超额），删除其余超出上限的快照
    const result = await client.query(
      `WITH ranked AS (
      SELECT version,row_number() OVER (ORDER BY saved_at DESC,version) AS position,
      sum(pg_column_size(data)::bigint) OVER (ORDER BY saved_at DESC,version ROWS UNBOUNDED PRECEDING) AS bytes
      FROM library_history
    ) DELETE FROM library_history h USING ranked r WHERE h.version=r.version
      AND r.position>1 AND (r.position>$1 OR r.bytes>$2)`,
      [historyPolicy.maxSnapshots, historyPolicy.maxBytes],
    );
    return result.rowCount;
  });
}

/**
 * 启动定时清理曲库历史快照的后台任务
 * @param pool 数据库连接池
 * @param options 可选配置：轮询间隔 intervalMs 与错误回调 onError
 * @returns 定时器句柄（已 unref，不阻塞进程退出）
 */
export function startHistoryRetention(
  pool: Pool,
  {
    intervalMs = 60000,
    onError = (error: unknown) =>
      console.warn("History retention:", (error as Error).message),
  } = {},
) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await pruneHistory(pool);
    } catch (error) {
      onError(error);
    } finally {
      busy = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return timer;
}
