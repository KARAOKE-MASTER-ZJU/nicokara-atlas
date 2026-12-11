import {
  BilibiliRequestPolicy,
  createBilibiliClient,
  createSearchCache,
} from "@atlas/bilibili";
import type {
  BilibiliClient,
  SearchIo,
  RequestPolicyOptions,
  SearchQuery,
} from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { createSearchStorage, restoreSearchPolicy } from "./storage.js";

// API 路由与后台任务共享同一进程内搜索缓存与 B 站客户端实例
const cache = createSearchCache({ maxEntries: 100 });
export let bilibili: BilibiliClient = createBilibiliClient();

/**
 * 使用共享搜索缓存执行 B 站检索
 * @param input 搜索条件
 * @param io 外部请求与日志等 IO 依赖（不含 cache）
 * @returns B 站搜索结果
 */
export function searchBilibili(
  input: SearchQuery,
  io: Omit<SearchIo, "cache">,
) {
  return bilibili.search(input, { cache, ...io });
}

/**
 * 将数据库持久化的搜索缓存与限速策略接入 B 站客户端，使服务重启后沿用上次的请求节奏
 * @param pool 数据库连接池
 * @param options 可选的搜索限速策略默认参数
 */
export async function initializeSearchRuntime(
  pool: DatabaseQuery,
  options?: RequestPolicyOptions,
) {
  // 从数据库恢复上次记录的限速状态，并与默认参数合并
  const saved = await restoreSearchPolicy(pool);
  const policy = new BilibiliRequestPolicy({ ...options, ...saved });
  // 用带持久化存储与自适应策略的新客户端替换默认实例
  bilibili = createBilibiliClient({
    policy,
    storage: createSearchStorage(pool),
  });
}
