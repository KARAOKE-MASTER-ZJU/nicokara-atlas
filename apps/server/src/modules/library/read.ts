import * as libraryChanges from "@atlas/shared/rules/library-changes";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { LibraryData, LibraryRow } from "./model.js";
import { readArchived } from "./history.js";
import * as repository from "./repository.js";

// 按连接池弱引用的近期曲库快照缓存，用于增量同步时快速计算 delta
const recentSnapshots = new WeakMap<
  DatabaseQuery,
  Map<string, { data: LibraryData; bytes: number; at: number }>
>();
// 单份内存快照最大存活时间（30 分钟）
const snapshotMaxAgeMs = 30 * 60 * 1000;
// 单个连接池内存快照总字节上限（32MB）
const snapshotCacheMaxBytes = 32 * 1024 * 1024;

/**
 * 将读取到的曲库快照深拷贝存入进程内存缓存，并按体积、数量和过期时间淘汰旧版本
 * @param pool 数据库查询对象（作为 WeakMap 键）
 * @param row 读取到的曲库记录
 */
function rememberSnapshot(pool: DatabaseQuery, row: LibraryRow | null) {
  if (!row?.data) return;
  let cache = recentSnapshots.get(pool);
  if (!cache) {
    cache = new Map();
    recentSnapshots.set(pool, cache);
  }
  if (cache.has(row.version)) return;
  const bytes = Buffer.byteLength(JSON.stringify(row.data));
  if (bytes > snapshotCacheMaxBytes) return;
  cache.set(row.version, {
    data: structuredClone(row.data),
    bytes,
    at: Date.now(),
  });
  // 按插入顺序（FIFO）清理超出 32MB、超过 3 份或已过期的旧快照
  let total = [...cache.values()].reduce((n, item) => n + item.bytes, 0);
  for (const [version, item] of cache) {
    if (
      total <= snapshotCacheMaxBytes &&
      cache.size <= 3 &&
      Date.now() - item.at < snapshotMaxAgeMs
    )
      break;
    cache.delete(version);
    total -= item.bytes;
  }
}

/**
 * 读取当前主曲库并顺带更新内存快照缓存
 * @param pool 数据库查询对象
 * @returns 主曲库记录，未初始化时返回 null
 */
export async function readLibrary(pool: DatabaseQuery) {
  const row = await repository.readCurrent(pool);
  rememberSnapshot(pool, row);
  return row;
}

/**
 * 根据客户端已同步的修订号返回无变更标记、增量 delta 或全量曲库
 * @param pool 数据库查询对象
 * @param since 客户端当前持有的曲库修订号
 * @returns 无变更对象、增量更新对象、完整曲库或 null
 */
export async function readLibraryUpdate(
  pool: DatabaseQuery,
  since: string | null,
) {
  // 先只查询轻量级的 version 列，版本一致时避免从数据库读取整份大 JSONB
  const head = await repository.readVersion(pool);
  if (!head) return null;
  if (since === head.version) return { version: head.version, unchanged: true };
  // 优先从进程内快照缓存寻找基准版本，未命中时再查历史归档表
  const cached = since ? recentSnapshots.get(pool)?.get(since) : undefined;
  const cachedBase =
    cached && Date.now() - cached.at < snapshotMaxAgeMs
      ? { version: since, data: cached.data }
      : null;
  const current = await readLibrary(pool);
  if (!current) return null;
  if (since === current.version)
    return { version: current.version, unchanged: true };
  // 仅当存在基准快照且差量 JSON 体积小于全量时返回增量更新，否则直接下发全量
  if (since) {
    const base = cachedBase ?? (await readArchived(pool, since));
    if (base) {
      const update = {
        version: current.version,
        baseVersion: since,
        delta: libraryChanges.delta(base.data, current.data),
      };
      if (JSON.stringify(update).length < JSON.stringify(current).length)
        return update;
    }
  }
  return current;
}

/**
 * 按修订号读取指定版本的曲库（优先匹配当前主版本，其次查询历史归档）
 * @param pool 数据库查询对象
 * @param version 目标修订号
 * @returns 匹配的曲库快照，不存在时返回 null
 */
export async function readLibraryVersion(
  pool: DatabaseQuery,
  version: string | null,
) {
  const current = await readLibrary(pool);
  if (current?.version === version) return current;
  return (await readArchived(pool, version)) || null;
}
