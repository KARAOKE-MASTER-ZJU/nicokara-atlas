import type { Pool, PoolClient } from "pg";
import { transaction } from "../../infra/db/database.js";
import type { DatabaseQuery } from "../../infra/db/database.js";
import * as repository from "./repository.js";
import type { FavoriteCollection } from "./repository.js";

interface CollectionInput {
  action:
    | "create"
    | "membership"
    | "move"
    | "reorder"
    | "remove"
    | "rename"
    | "delete";
  collectionId: string;
  name: string;
  itemIds: string[];
  baseItemIds: string[];
  collectionIds: string[];
  mode: "replace" | "add";
  beforeItemId: string | null;
}

export function listFavorites(db: DatabaseQuery, owner: string) {
  return repository.listFavoriteItems(db, owner);
}

// Each chunk updates both the compatibility list and collection membership atomically.
export async function setFavoritesBatch(
  pool: Pool,
  userId: string,
  itemIds: unknown,
  enabled: unknown,
) {
  if (
    !Array.isArray(itemIds) ||
    !itemIds.length ||
    itemIds.length > 500 ||
    itemIds.some((id) => typeof id !== "string" || !id || id.length > 256) ||
    typeof enabled !== "boolean"
  )
    throw Object.assign(new Error("每批请选择 1 到 500 项收藏"), {
      status: 400,
    });
  const ids = [...new Set(itemIds as string[])];
  return setDefaultFavorites(pool, userId, ids, enabled);
}

const fail = (message: string) =>
  Object.assign(new Error(message), { status: 400 });
const collectionId = (id: unknown) =>
  typeof id === "string" && /^(?:default|[0-9a-f-]{36})$/i.test(id);
function validItems(ids: unknown): string[] {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 500 ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 256)
  )
    throw fail("每次请选择 1 到 500 项收藏");
  return [...new Set(ids as string[])];
}
async function writeItems(
  client: PoolClient,
  owner: string,
  collection: FavoriteCollection,
  items: string[],
) {
  await repository.saveCollectionItems(client, owner, collection.id, items);
  collection.itemIds = items;
}
function snapshot(collections: FavoriteCollection[]) {
  return {
    collections,
    favorites: [
      ...new Set(collections.flatMap((collection) => collection.itemIds)),
    ],
  };
}
export async function listFavoriteCollections(pool: Pool, owner: string) {
  return transaction(pool, async (client) =>
    snapshot(await repository.initializeCollections(client, owner)),
  );
}
export async function setDefaultFavorites(
  pool: Pool,
  owner: string,
  itemIds: unknown,
  enabled: unknown,
) {
  const ids = validItems(itemIds);
  if (typeof enabled !== "boolean") throw fail("收藏参数格式不正确");
  return transaction(pool, async (client) => {
    const collections = await repository.initializeCollections(client, owner),
      selected = new Set(ids);
    if (enabled) {
      await repository.addFavoriteItems(client, owner, ids);
      const assigned = new Set(
          collections.flatMap((collection) => collection.itemIds),
        ),
        target = collections.find((collection) => collection.id === "default")!;
      await writeItems(client, owner, target, [
        ...target.itemIds,
        ...ids.filter((id) => !assigned.has(id)),
      ]);
    } else {
      await repository.removeFavoriteItems(client, owner, ids);
      for (const collection of collections)
        if (collection.itemIds.some((id) => selected.has(id)))
          await writeItems(
            client,
            owner,
            collection,
            collection.itemIds.filter((id) => !selected.has(id)),
          );
    }
    return { success: true, itemIds: ids, enabled };
  });
}
export async function changeFavoriteCollections(
  pool: Pool,
  owner: string,
  raw: unknown,
) {
  // Keep the existing action-specific validation and its error order.
  const input = raw as CollectionInput;
  if (
    !input ||
    ![
      "create",
      "membership",
      "move",
      "reorder",
      "remove",
      "rename",
      "delete",
    ].includes(input.action)
  )
    throw fail("合集操作无效");
  if (input.action === "reorder") {
    const valid = (ids: unknown) =>
      Array.isArray(ids) &&
      ids.length <= 50000 &&
      ids.every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
      ) &&
      new Set(ids).size === ids.length;
    if (!valid(input.itemIds) || !valid(input.baseItemIds))
      throw fail("合集排序参数无效");
    const original = new Set(input.baseItemIds);
    if (
      input.itemIds.length !== input.baseItemIds.length ||
      input.itemIds.some((id) => !original.has(id))
    )
      throw fail("合集排序参数无效");
  }
  const ids = ["membership", "move", "remove"].includes(input.action)
    ? validItems(input.itemIds)
    : [];
  if (
    input.action === "membership" &&
    (!Array.isArray(input.collectionIds) ||
      input.collectionIds.length > 100 ||
      input.collectionIds.some((id) => !collectionId(id)) ||
      !["replace", "add"].includes(input.mode))
  )
    throw fail("请选择有效的收藏合集");
  if (
    ["create", "rename"].includes(input.action) &&
    (typeof input.name !== "string" ||
      ![...input.name.trim()].length ||
      [...input.name.trim()].length > 40 ||
      /[\u0000-\u001f\u007f]/.test(input.name))
  )
    throw fail("合集名称应为 1 到 40 个字符");
  if (input.action !== "membership" && !collectionId(input.collectionId))
    throw fail("合集编号无效");
  return transaction(pool, async (client) => {
    const collections = await repository.initializeCollections(client, owner),
      target = collections.find(
        (collection) => collection.id === input.collectionId,
      );
    if (input.action === "create") {
      if (
        input.collectionId === "default" ||
        collections.some(
          (collection) =>
            collection.name === input.name.trim() &&
            collection.id !== input.collectionId,
        )
      )
        throw fail("已有同名合集");
      if (target) {
        if (target.name !== input.name.trim()) throw fail("合集编号已被使用");
        return snapshot(collections);
      }
      if (collections.length >= 100) throw fail("最多创建 100 个合集");
      await repository.createCollection(
        client,
        owner,
        input.collectionId,
        input.name.trim(),
      );
      collections.push({
        id: input.collectionId,
        name: input.name.trim(),
        itemIds: [],
      });
    } else if (input.action === "membership") {
      const chosen = new Set(input.collectionIds),
        selected = new Set(ids);
      if (
        [...chosen].some(
          (id) => !collections.some((collection) => collection.id === id),
        )
      )
        throw fail("合集不存在，请刷新重试");
      for (const collection of collections) {
        const items = chosen.has(collection.id)
          ? [
              ...collection.itemIds,
              ...ids.filter((id) => !collection.itemIds.includes(id)),
            ]
          : input.mode === "replace"
            ? collection.itemIds.filter((id) => !selected.has(id))
            : collection.itemIds;
        if (JSON.stringify(items) !== JSON.stringify(collection.itemIds))
          await writeItems(client, owner, collection, items);
      }
      const remaining = new Set(
        collections.flatMap((collection) => collection.itemIds),
      );
      const added = ids.filter((id) => remaining.has(id)),
        removed = ids.filter((id) => !remaining.has(id));
      if (added.length) await repository.addFavoriteItems(client, owner, added);
      if (removed.length)
        await repository.removeFavoriteItems(client, owner, removed);
    } else {
      if (!target) throw fail("合集不存在，请刷新重试");
      if (input.action === "reorder") {
        if (JSON.stringify(target.itemIds) === JSON.stringify(input.itemIds))
          return snapshot(collections);
        if (
          JSON.stringify(target.itemIds) !== JSON.stringify(input.baseItemIds)
        )
          throw Object.assign(Error("合集内容或顺序已变化，请取消调整后重试"), {
            status: 409,
          });
        await writeItems(client, owner, target, input.itemIds);
      } else if (input.action === "move") {
        const selected = new Set(ids);
        if (
          ids.some((id) => !target.itemIds.includes(id)) ||
          (input.beforeItemId !== null &&
            (!target.itemIds.includes(input.beforeItemId) ||
              selected.has(input.beforeItemId)))
        )
          throw fail("合集内容已变化，请刷新重试");
        const items = target.itemIds.filter((id) => !selected.has(id)),
          index =
            input.beforeItemId === null
              ? items.length
              : items.indexOf(input.beforeItemId);
        items.splice(
          index,
          0,
          ...target.itemIds.filter((id) => selected.has(id)),
        );
        await writeItems(client, owner, target, items);
      } else if (input.action === "rename") {
        if (target.id === "default") throw fail("默认收藏夹不能改名");
        if (
          collections.some(
            (collection) =>
              collection.id !== target.id &&
              collection.name === input.name.trim(),
          )
        )
          throw fail("已有同名合集");
        await repository.renameCollection(
          client,
          owner,
          target.id,
          input.name.trim(),
        );
        target.name = input.name.trim();
      } else {
        if (input.action === "delete" && target.id === "default")
          throw fail("默认收藏夹不能删除");
        const selected = new Set(
            input.action === "delete" ? target.itemIds : ids,
          ),
          removed = target.itemIds.filter((id) => selected.has(id));
        await writeItems(
          client,
          owner,
          target,
          target.itemIds.filter((id) => !selected.has(id)),
        );
        if (input.action === "delete") {
          // Preserve the songs of a removed collection in the default folder.
          const fallback = collections.find(
              (collection) => collection.id === "default",
            )!,
            assigned = new Set(
              collections.flatMap((collection) => collection.itemIds),
            );
          await writeItems(client, owner, fallback, [
            ...fallback.itemIds,
            ...removed.filter((id) => !assigned.has(id)),
          ]);
          await repository.removeCollection(client, owner, target.id);
          collections.splice(collections.indexOf(target), 1);
        } else {
          const assigned = new Set(
              collections.flatMap((collection) => collection.itemIds),
            ),
            unassigned = removed.filter((id) => !assigned.has(id));
          if (unassigned.length)
            await repository.removeFavoriteItems(client, owner, unassigned);
        }
      }
    }
    return snapshot(collections);
  });
}
