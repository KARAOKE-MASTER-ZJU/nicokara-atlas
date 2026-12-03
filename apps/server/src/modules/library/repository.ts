import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { archiveBackgroundSnapshot, archiveManualSnapshot } from "./history.js";
import type { LibraryData, LibraryRow } from "./model.js";

/**
 * 读取主曲库的完整数据与修订号
 * @param db 数据库查询对象
 * @returns 主曲库记录，不存在时返回 null
 */
export async function readCurrent(
  db: DatabaseQuery,
): Promise<LibraryRow | null> {
  const result = await db.query<LibraryRow>(
    "SELECT data, version FROM library_state WHERE id = 'main'",
  );
  return result.rows[0] ?? null;
}

/**
 * 仅读取主曲库的 JSONB 数据部分
 * @param db 数据库查询对象
 * @returns 曲库数据对象，不存在时返回 undefined
 */
export async function readLibraryData(
  db: DatabaseQuery,
): Promise<LibraryData | undefined> {
  const result = await db.query<{ data: LibraryData }>(
    "SELECT data FROM library_state WHERE id='main'",
  );
  return result.rows[0]?.data;
}

/**
 * 仅查询主曲库的当前修订号，避免加载整份 JSONB
 * @param db 数据库查询对象
 * @returns 包含 version 字段的记录，不存在时返回 undefined
 */
export async function readVersion(db: DatabaseQuery) {
  const result = await db.query<{ version: string }>(
    "SELECT version FROM library_state WHERE id = 'main'",
  );
  return result.rows[0];
}

/**
 * 在事务内对主曲库行加 FOR UPDATE 排他锁并读取完整记录
 * @param client 事务内的数据库连接
 * @returns 加锁后的主曲库记录，不存在时返回 undefined
 */
export async function lockLibrary(
  client: PoolClient,
): Promise<LibraryRow | undefined> {
  const result = await client.query<LibraryRow>(
    "SELECT data, version FROM library_state WHERE id = 'main' FOR UPDATE",
  );
  return result.rows[0];
}

/**
 * 锁住主曲库行并返回最新记录；若调用方预先读取的快照未过期则直接复用，减少大对象传输
 * @param client 事务内的数据库连接
 * @param snapshot 调用方在加锁前预读的曲库快照
 * @returns 已加锁的最新曲库记录
 */
export async function requireLockedLibrary(
  client: PoolClient,
  snapshot?: LibraryRow,
): Promise<LibraryRow> {
  if (snapshot) {
    // 仅锁行并读取 version，未变化时直接复用调用方的预读快照
    const locked = await client.query<{ version: string }>(
      "SELECT version FROM library_state WHERE id = 'main' FOR UPDATE",
    );
    if (!locked.rows[0]) throw new Error("Missing main library");
    if (locked.rows[0].version === snapshot.version) return snapshot;
  }
  const row = await lockLibrary(client);
  if (!row) throw new Error("Missing main library");
  return row;
}

/**
 * 首次初始化主曲库行，已存在时静默跳过
 * @param client 事务内的数据库连接
 * @param data 初始曲库数据
 * @param version 初始修订号
 * @returns 插入成功时返回曲库记录，已存在冲突时返回 undefined
 */
export async function insertLibrary(
  client: PoolClient,
  data: LibraryData,
  version: string,
): Promise<LibraryRow | undefined> {
  const result = await client.query<LibraryRow>(
    "INSERT INTO library_state(id, data, version) VALUES ('main', $1, $2) ON CONFLICT DO NOTHING RETURNING data, version",
    [data, version],
  );
  return result.rows[0];
}

/**
 * 先归档当前快照再按预期修订号条件更新主曲库，用于前台编辑的并发版本保护
 * @param client 事务内的数据库连接
 * @param current 当前已读取的曲库快照（其 version 作为更新条件）
 * @param data 新曲库数据
 * @param version 新修订号
 * @returns 更新后的曲库记录；若版本已变化则返回 undefined 供调用方抛 409 并回滚
 */
export async function replaceLibraryAtVersion(
  client: PoolClient,
  current: LibraryRow,
  data: LibraryData,
  version: string,
): Promise<LibraryRow | undefined> {
  // 归档与带 version 条件的 UPDATE 共处同一事务，条件不满足时调用方抛错会一并回滚
  await archiveManualSnapshot(client, current);
  const result = await client.query<LibraryRow>(
    "UPDATE library_state SET data = $1, version = $2 WHERE id = 'main' AND version = $3 RETURNING data, version",
    [data, version, current.version],
  );
  return result.rows[0];
}

/**
 * 基于调用方已持有的主曲库行锁归档旧版本并写回新曲库，确保与任务状态在同一事务提交
 * @param client 持有主曲库行锁的事务连接
 * @param current 加锁读到的当前曲库快照
 * @param data 待写回的新曲库数据
 * @param options 可选配置：background 为 true 时按后台时间间隔限频归档，false 时全量归档
 * @returns 新生成的修订号
 */
export async function replaceLockedLibrary(
  client: PoolClient,
  current: LibraryRow,
  data: LibraryData,
  { background = true } = {},
): Promise<string> {
  if (background) {
    await archiveBackgroundSnapshot(client, current.version);
  } else {
    await archiveManualSnapshot(client, current);
  }
  const version = randomUUID();
  await client.query(
    "UPDATE library_state SET data=$1,version=$2 WHERE id='main'",
    [data, version],
  );
  return version;
}
