import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import { existingFavoriteItems, initializeCollections } from "./repository.js";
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
    const existing = await existingFavoriteItems(client, ids);
    const savedIds = ids.filter((id) => existing.has(id));
    const folders = await lockCollections(client, owner);
    await folders.setFavorites(savedIds, enabled);
    return { success: true, itemIds: savedIds, enabled };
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
    if ("itemIds" in command) {
      const anchor =
        command.action === "move" && typeof command.beforeItemId === "string"
          ? command.beforeItemId
          : undefined;
      const requested = new Set(command.itemIds);
      if (command.action === "reorder")
        for (const id of command.baseItemIds) requested.add(id);
      if (anchor !== undefined) requested.add(anchor);
      const existing = await existingFavoriteItems(client, [...requested]);
      command.itemIds = command.itemIds.filter((id) => existing.has(id));
      if (command.action === "reorder")
        command.baseItemIds = command.baseItemIds.filter((id) =>
          existing.has(id),
        );
      // 参照项已经删除，这次移动保留收藏夹现有的顺序。
      if (anchor !== undefined && !existing.has(anchor)) command.itemIds = [];
    }
    const folders = await lockCollections(client, owner);
    await folders.apply(command);
    return folders.snapshot();
  });
}
