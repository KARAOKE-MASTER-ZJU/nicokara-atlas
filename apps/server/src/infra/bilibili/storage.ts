import type { SearchPolicyState, SearchStorage } from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";

/**
 * 将 B 站搜索结果安全序列化为 PostgreSQL jsonb 可接受的 JSON 字符串
 * @param data 待序列化的搜索结果数据
 * @returns 清理掉孤立代理项与 NUL 字符后的 JSON 字符串
 */
export function serializeSearchJson(data: unknown) {
  // B 站简介偶尔包含 NUL 字节或孤立 UTF-16 代理项，PostgreSQL jsonb 会直接拒收
  return JSON.stringify(data, (_key, value) =>
    typeof value === "string"
      ? value.toWellFormed().replace(/\u0000/g, "")
      : value,
  );
}

/**
 * 从数据库读取 B 站自适应搜索限速策略的持久化状态
 * @param db 数据库查询对象
 * @returns 已保存的策略状态及状态回写函数
 */
export async function restoreSearchPolicy(db: DatabaseQuery) {
  // 每个上游接口路径一行，键里带路径。
  const { rows } = await db.query<{ id: string; data: SearchPolicyState }>(
    "SELECT id, data FROM search_runtime_state WHERE id LIKE '%/%'",
  );
  return {
    states: new Map(rows.map(({ id, data }) => [id, data])),
    async save(id: string, data: SearchPolicyState) {
      await db.query(
        "INSERT INTO search_runtime_state(id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
        [id, JSON.stringify(data)],
      );
    },
  };
}

/**
 * 创建基于 PostgreSQL 的 B 站搜索结果缓存存储（有效期 7 天）
 * @param db 数据库查询对象
 * @returns 实现 SearchStorage 接口的读写删除对象
 */
export function createSearchStorage(db: DatabaseQuery): SearchStorage {
  return {
    // 仅返回 7 天内更新过的有效缓存
    async get(key) {
      const result = await db.query<{ data: unknown }>(
        "SELECT data FROM search_request_cache WHERE key=$1 AND updated_at>now()-interval '7 days'",
        [key],
      );
      return result.rows[0]?.data;
    },
    // 写入或刷新缓存条目
    async put(key, data) {
      await db.query(
        "INSERT INTO search_request_cache(key,data) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET data=EXCLUDED.data,updated_at=now()",
        [key, serializeSearchJson(data)],
      );
    },
    // 删除指定键的缓存条目
    async delete(key) {
      await db.query("DELETE FROM search_request_cache WHERE key=$1", [key]);
    },
  };
}
