import type { PoolClient } from "pg";
import * as repository from "./repository.js";
import type { FavoriteCollection } from "./repository.js";
import { invalidCollection } from "./collection-command.js";
import type { CollectionCommand } from "./collection-command.js";

/**
 * 判断两个条目 ID 序列是否长度和顺序完全一致
 * @param current 当前序列
 * @param proposed 目标序列
 * @returns 是否完全一致
 */
function sameOrder(current: string[], proposed: string[]) {
  return (
    current.length === proposed.length &&
    current.every((id, index) => id === proposed[index])
  );
}

// 在账号行锁（profiles FOR UPDATE）保护下加载同一账号的全部合集，
// 每次写库时同步更新内存副本，确保同一事务内后续判断看到最新状态。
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

  /**
   * 汇总当前所有合集中包含的收藏条目 ID 集合
   * @returns 去重后的已归属条目 ID 集合
   */
  private assignedIds() {
    return new Set(this.folders.flatMap((folder) => folder.itemIds));
  }

  /**
   * 返回当前合集列表与扁平化已收藏条目列表的快照
   * @returns 合集数组与全部收藏条目 ID 数组
   */
  snapshot() {
    return { collections: this.folders, favorites: [...this.assignedIds()] };
  }

  /**
   * 按合集 ID 查找对应合集，不存在时抛出 400 错误
   * @param id 合集 ID
   * @returns 匹配的合集对象
   */
  private requireFolder(id: string) {
    const folder = this.folders.find((folder) => folder.id === id);
    if (!folder) throw invalidCollection("合集不存在，请刷新重试");
    return folder;
  }

  /**
   * 持久化单个合集的条目列表并同步更新内存副本
   * @param folder 目标合集
   * @param items 新的有序条目 ID 列表
   */
  private async write(folder: FavoriteCollection, items: string[]) {
    await repository.saveCollectionItems(
      this.client,
      this.owner,
      folder.id,
      items,
    );
    folder.itemIds = items;
  }

  /**
   * 将尚未归属任何合集的条目追加到默认收藏夹
   * @param ids 待检查的条目 ID 列表
   */
  private async assignUnfiledToDefault(ids: string[]) {
    const assigned = this.assignedIds();
    const folder = this.requireFolder("default");
    const additions = ids.filter((id) => !assigned.has(id));
    if (additions.length)
      await this.write(folder, [...folder.itemIds, ...additions]);
  }

  /**
   * 批量开启或取消条目的收藏状态，并同步维护各合集中的条目归属
   * @param ids 待操作的条目 ID 列表
   * @param enabled true 表示收藏，false 表示取消收藏
   */
  async setFavorites(ids: string[], enabled: boolean) {
    if (enabled) {
      await repository.addFavoriteItems(this.client, this.owner, ids);
      // 尚未在任何合集里的条目统一放入默认收藏夹
      await this.assignUnfiledToDefault(ids);
      return;
    }
    // 成员记录随收藏级联删除。
    await repository.removeFavoriteItems(this.client, this.owner, ids);
    const selected = new Set(ids);
    for (const folder of this.folders)
      folder.itemIds = folder.itemIds.filter((id) => !selected.has(id));
  }

  /**
   * 分发并执行单条收藏合集写操作指令
   * @param command 已校验的合集操作指令
   */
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

  /**
   * 创建自建合集；同 ID 同名视为幂等重试，最多允许 100 个合集
   * @param id 新合集 UUID
   * @param name 合集名称
   */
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

  /**
   * 重命名自建合集，禁止修改默认收藏夹或与其他合集重名
   * @param folder 目标合集
   * @param name 新名称
   */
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

  /**
   * 批量调整条目的合集归属，并根据最终归属同步 user_favorites 总收藏状态
   * @param command 包含目标合集列表、条目列表及追加/替换模式的指令
   */
  private async changeMembership({
    collectionIds,
    itemIds,
    mode,
  }: Extract<CollectionCommand, { action: "membership" }>) {
    const chosen = new Set(collectionIds);
    for (const id of chosen) this.requireFolder(id);
    const selected = new Set(itemIds);
    // 先建收藏，才能把它放进目标收藏夹。
    if (chosen.size && itemIds.length)
      await repository.addFavoriteItems(this.client, this.owner, itemIds);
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
    const removed = itemIds.filter((id) => !remaining.has(id));
    if (removed.length)
      await repository.removeFavoriteItems(this.client, this.owner, removed);
  }

  /**
   * 保存整份合集的新排序，带基于 baseItemIds 的乐观并发冲突检测
   * @param folder 目标合集
   * @param command 包含目标顺序 itemIds 与排序基准顺序 baseItemIds 的指令
   */
  private async reorder(
    folder: FavoriteCollection,
    { itemIds, baseItemIds }: Extract<CollectionCommand, { action: "reorder" }>,
  ) {
    // 失效条目已过滤，两份顺序必须包含相同的有效条目。
    const original = new Set(baseItemIds);
    if (
      itemIds.length !== original.size ||
      itemIds.some((id) => !original.has(id))
    )
      throw invalidCollection("合集排序参数无效");
    // 当前顺序已与目标一致时直接返回，支持客户端重试幂等
    if (sameOrder(folder.itemIds, itemIds)) return;
    // 当前顺序与用户开始拖拽时的基准不一致，说明存在并发改动，返回 409 冲突
    if (!sameOrder(folder.itemIds, baseItemIds)) {
      throw Object.assign(Error("合集内容或顺序已变化，请取消调整后重试"), {
        status: 409,
      });
    }
    await this.write(folder, itemIds);
  }

  /**
   * 将合集内指定条目移动到目标锚点之前，保留被选中条目的相对顺序
   * @param folder 目标合集
   * @param command 包含待移动条目列表与目标锚点 beforeItemId（null 表示移至末尾）的指令
   */
  private async move(
    folder: FavoriteCollection,
    { itemIds, beforeItemId }: Extract<CollectionCommand, { action: "move" }>,
  ) {
    if (!itemIds.length) return;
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

  /**
   * 从指定合集中移除条目；若移除后不再属于任何合集，则同步取消其收藏状态
   * @param folder 目标合集
   * @param ids 待移除的条目 ID 列表
   */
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

  /**
   * 删除自建合集，并将仅存在于该合集中的条目兜底迁回默认收藏夹
   * @param folder 待删除的自建合集
   */
  private async deleteFolder(folder: FavoriteCollection) {
    if (folder.id === "default") throw invalidCollection("默认收藏夹不能删除");
    const removed = folder.itemIds;
    // 先清空待删合集，再计算未归属条目以识别仅在该合集里的收藏
    await this.write(folder, []);
    await this.assignUnfiledToDefault(removed);
    await repository.removeCollection(this.client, this.owner, folder.id);
    this.folders.splice(this.folders.indexOf(folder), 1);
  }
}
