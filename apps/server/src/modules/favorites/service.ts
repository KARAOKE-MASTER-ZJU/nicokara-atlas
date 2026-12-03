import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import { initializeCollections } from "./repository.js";
import { LockedCollections } from "./collections.js";
import {
  invalidCollection,
  parseCollectionCommand,
  selectedItemIds,
} from "./collection-command.js";

/**
 * 在当前事务内锁定账号行并构建合集操作句柄
 * @param client 事务内的数据库连接
 * @param owner 用户 ID
 * @returns 已加锁的 LockedCollections 实例
 */
async function lockCollections(client: PoolClient, owner: string) {
  const folders = await initializeCollections(client, owner);
  return new LockedCollections(client, owner, folders);
}

/**
 * 查询用户的全部收藏合集及收藏条目快照
 * @param pool 数据库连接池
 * @param owner 用户 ID
 * @returns 包含 collections 与 favorites 的快照
 */
export function listFavoriteCollections(pool: Pool, owner: string) {
  return transaction(pool, async (client) =>
    (await lockCollections(client, owner)).snapshot(),
  );
}

/**
 * 批量设置指定条目的收藏开关状态
 * @param pool 数据库连接池
 * @param owner 用户 ID
 * @param itemIds 待操作的条目 ID 列表
 * @param enabled 收藏状态开关
 * @returns 批量操作结果及去重后的条目 ID 列表
 */
export async function setFavoritesBatch(
  pool: Pool,
  owner: string,
  itemIds: unknown,
  enabled: unknown,
) {
  const message = "每批请选择 1 到 500 项收藏";
  const ids = selectedItemIds(itemIds, message);
  if (typeof enabled !== "boolean") throw invalidCollection(message);
  return transaction(pool, async (client) => {
    const folders = await lockCollections(client, owner);
    await folders.setFavorites(ids, enabled);
    return { success: true, itemIds: ids, enabled };
  });
}

/**
 * 解析并执行单条收藏合集变更指令，返回修改后的全量快照
 * @param pool 数据库连接池
 * @param owner 用户 ID
 * @param value 客户端提交的原始合集操作指令
 * @returns 更新后的合集与收藏列表快照
 */
export async function changeFavoriteCollections(
  pool: Pool,
  owner: string,
  value: unknown,
) {
  const command = parseCollectionCommand(value);
  return transaction(pool, async (client) => {
    const folders = await lockCollections(client, owner);
    await folders.apply(command);
    return folders.snapshot();
  });
}
