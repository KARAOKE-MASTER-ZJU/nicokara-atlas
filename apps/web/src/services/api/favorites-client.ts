import { apiRequest, isRecord } from "./http.ts";

export interface FavoriteCollection {
  readonly id: string;
  readonly name: string;
  readonly itemIds: readonly string[];
}

export interface FavoriteSnapshot {
  readonly collections: readonly FavoriteCollection[];
  readonly favorites: readonly string[];
}

type CollectionUpdate =
  | { action: "create"; collectionId: string; name: string }
  | {
      action: "membership";
      itemIds: readonly string[];
      collectionIds: readonly string[];
      mode: "add" | "replace";
    }
  | {
      action: "reorder";
      collectionId: string;
      baseItemIds: readonly string[];
      itemIds: readonly string[];
    };

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

function parseCollections(value: unknown): FavoriteSnapshot {
  if (
    !isRecord(value) ||
    !Array.isArray(value.collections) ||
    !stringArray(value.favorites)
  ) {
    throw new Error("收藏合集响应不完整，请重试");
  }
  const collections = value.collections.map(
    (item: unknown): FavoriteCollection => {
      if (
        !isRecord(item) ||
        typeof item.id !== "string" ||
        typeof item.name !== "string" ||
        !stringArray(item.itemIds)
      ) {
        throw new Error("收藏合集响应不完整，请重试");
      }
      return { id: item.id, name: item.name, itemIds: item.itemIds };
    },
  );
  return { collections, favorites: value.favorites };
}

export const readFavorites = async () =>
  parseCollections(await apiRequest("/favorite-collections"));
export const changeCollection = async (body: CollectionUpdate) =>
  parseCollections(await apiRequest("/favorite-collections", { body }));

export async function setDefaultFavorites(
  itemIds: readonly string[],
  enabled: boolean,
): Promise<readonly string[]> {
  if (itemIds.length === 1) {
    await apiRequest("/favorites", { body: { itemId: itemIds[0], enabled } });
    return itemIds;
  }
  const result = await apiRequest("/favorites/batch", {
    body: { itemIds, enabled },
  });
  return isRecord(result) && stringArray(result.itemIds)
    ? result.itemIds
    : itemIds;
}

export async function readPreferences(): Promise<ReadonlyMap<string, string>> {
  const value = await apiRequest("/resource-preferences");
  if (!isRecord(value)) throw new Error("资源偏好响应不完整，请重试");
  return new Map(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export async function setResourcePreference(
  songId: string,
  videoId: string | null,
) {
  await apiRequest("/resource-preferences", { body: { songId, videoId } });
}
