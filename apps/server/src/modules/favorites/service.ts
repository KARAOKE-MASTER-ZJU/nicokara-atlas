import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import { initializeCollections } from "./repository.js";
import { LockedCollections } from "./collections.js";
import {
  invalidCollection,
  parseCollectionCommand,
  selectedItemIds,
} from "./collection-command.js";

async function lockCollections(client: PoolClient, owner: string) {
  const folders = await initializeCollections(client, owner);
  return new LockedCollections(client, owner, folders);
}

export function listFavoriteCollections(pool: Pool, owner: string) {
  return transaction(pool, async (client) =>
    (await lockCollections(client, owner)).snapshot(),
  );
}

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

/** 把请求解析成一个合集操作，锁住账号的收藏记录后执行，返回修改后的全部合集。 */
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
