import type { PoolClient } from "pg";
import * as repository from "./repository.js";
import type { FavoriteCollection } from "./repository.js";
import { invalidCollection } from "./collection-command.js";
import type { CollectionCommand } from "./collection-command.js";

function sameOrder(current: string[], proposed: string[]) {
  return (
    current.length === proposed.length &&
    current.every((id, index) => id === proposed[index])
  );
}

// All folders for one account are loaded under the profile row lock. Update the
// in-memory membership with each write so later decisions see the same transaction.
export class LockedCollections {
  private readonly client: PoolClient;
  private readonly owner: string;
  private readonly folders: FavoriteCollection[];

  constructor(
    client: PoolClient,
    owner: string,
    folders: FavoriteCollection[],
  ) {
    this.client = client;
    this.owner = owner;
    this.folders = folders;
  }

  private assignedIds() {
    return new Set(this.folders.flatMap((folder) => folder.itemIds));
  }

  snapshot() {
    return { collections: this.folders, favorites: [...this.assignedIds()] };
  }

  private requireFolder(id: string) {
    const folder = this.folders.find((folder) => folder.id === id);
    if (!folder) throw invalidCollection("合集不存在，请刷新重试");
    return folder;
  }

  private async write(folder: FavoriteCollection, items: string[]) {
    await repository.saveCollectionItems(
      this.client,
      this.owner,
      folder.id,
      items,
    );
    folder.itemIds = items;
  }

  private async assignUnfiledToDefault(ids: string[]) {
    const assigned = this.assignedIds();
    const folder = this.requireFolder("default");
    await this.write(folder, [
      ...folder.itemIds,
      ...ids.filter((id) => !assigned.has(id)),
    ]);
  }

  async setFavorites(ids: string[], enabled: boolean) {
    if (enabled) {
      await repository.addFavoriteItems(this.client, this.owner, ids);
      await this.assignUnfiledToDefault(ids);
      return;
    }
    await repository.removeFavoriteItems(this.client, this.owner, ids);
    const selected = new Set(ids);
    for (const folder of this.folders) {
      if (folder.itemIds.some((id) => selected.has(id))) {
        await this.write(
          folder,
          folder.itemIds.filter((id) => !selected.has(id)),
        );
      }
    }
  }

  async apply(command: CollectionCommand) {
    switch (command.action) {
      case "create":
        return this.create(command.collectionId, command.name);
      case "membership":
        return this.changeMembership(command);
      case "reorder":
        return this.reorder(this.requireFolder(command.collectionId), command);
      case "move":
        return this.move(this.requireFolder(command.collectionId), command);
      case "rename":
        return this.rename(
          this.requireFolder(command.collectionId),
          command.name,
        );
      case "remove":
        return this.removeItems(
          this.requireFolder(command.collectionId),
          command.itemIds,
        );
      case "delete":
        return this.deleteFolder(this.requireFolder(command.collectionId));
    }
  }

  private async create(id: string, name: string) {
    if (
      id === "default" ||
      this.folders.some((folder) => folder.name === name && folder.id !== id)
    ) {
      throw invalidCollection("已有同名合集");
    }
    const existing = this.folders.find((folder) => folder.id === id);
    if (existing) {
      if (existing.name !== name) throw invalidCollection("合集编号已被使用");
      return;
    }
    if (this.folders.length >= 100)
      throw invalidCollection("最多创建 100 个合集");
    await repository.createCollection(this.client, this.owner, id, name);
    this.folders.push({ id, name, itemIds: [] });
  }

  private async rename(folder: FavoriteCollection, name: string) {
    if (folder.id === "default") throw invalidCollection("默认收藏夹不能改名");
    if (
      this.folders.some(
        (other) => other.id !== folder.id && other.name === name,
      )
    ) {
      throw invalidCollection("已有同名合集");
    }
    await repository.renameCollection(this.client, this.owner, folder.id, name);
    folder.name = name;
  }

  private async changeMembership({
    collectionIds,
    itemIds,
    mode,
  }: Extract<CollectionCommand, { action: "membership" }>) {
    const chosen = new Set(collectionIds);
    for (const id of chosen) this.requireFolder(id);
    const selected = new Set(itemIds);
    for (const folder of this.folders) {
      const current = folder.itemIds;
      if (chosen.has(folder.id)) {
        const additions = itemIds.filter((id) => !current.includes(id));
        if (additions.length)
          await this.write(folder, [...current, ...additions]);
      } else if (mode === "replace" && current.some((id) => selected.has(id))) {
        await this.write(
          folder,
          current.filter((id) => !selected.has(id)),
        );
      }
    }
    const remaining = this.assignedIds();
    const added = itemIds.filter((id) => remaining.has(id));
    const removed = itemIds.filter((id) => !remaining.has(id));
    if (added.length)
      await repository.addFavoriteItems(this.client, this.owner, added);
    if (removed.length)
      await repository.removeFavoriteItems(this.client, this.owner, removed);
  }

  private async reorder(
    folder: FavoriteCollection,
    { itemIds, baseItemIds }: Extract<CollectionCommand, { action: "reorder" }>,
  ) {
    // A replay after a lost response is already complete. Any other stale base
    // would overwrite a membership or order change made in another session.
    if (sameOrder(folder.itemIds, itemIds)) return;
    if (!sameOrder(folder.itemIds, baseItemIds)) {
      throw Object.assign(Error("合集内容或顺序已变化，请取消调整后重试"), {
        status: 409,
      });
    }
    await this.write(folder, itemIds);
  }

  private async move(
    folder: FavoriteCollection,
    { itemIds, beforeItemId }: Extract<CollectionCommand, { action: "move" }>,
  ) {
    if (itemIds.some((id) => !folder.itemIds.includes(id)))
      throw invalidCollection("合集内容已变化，请刷新重试");
    const selected = new Set(itemIds);
    const items = folder.itemIds.filter((id) => !selected.has(id));
    const index =
      beforeItemId === null
        ? items.length
        : items.findIndex((id) => id === beforeItemId);
    if (index < 0) throw invalidCollection("合集内容已变化，请刷新重试");
    items.splice(index, 0, ...folder.itemIds.filter((id) => selected.has(id)));
    await this.write(folder, items);
  }

  private async removeItems(folder: FavoriteCollection, ids: string[]) {
    const selected = new Set(ids);
    const removed = folder.itemIds.filter((id) => selected.has(id));
    await this.write(
      folder,
      folder.itemIds.filter((id) => !selected.has(id)),
    );
    const remaining = this.assignedIds();
    const unfiled = removed.filter((id) => !remaining.has(id));
    if (unfiled.length)
      await repository.removeFavoriteItems(this.client, this.owner, unfiled);
  }

  private async deleteFolder(folder: FavoriteCollection) {
    if (folder.id === "default") throw invalidCollection("默认收藏夹不能删除");
    const removed = folder.itemIds;
    await this.write(folder, []);
    // Deleting a folder preserves songs that would otherwise lose their last membership.
    await this.assignUnfiledToDefault(removed);
    await repository.removeCollection(this.client, this.owner, folder.id);
    this.folders.splice(this.folders.indexOf(folder), 1);
  }
}
