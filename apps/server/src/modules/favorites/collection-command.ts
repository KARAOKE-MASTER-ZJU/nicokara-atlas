export type CollectionCommand =
  | { action: "create" | "rename"; collectionId: string; name: string }
  | {
      action: "membership";
      itemIds: string[];
      collectionIds: string[];
      mode: "add" | "replace";
    }
  | {
      action: "reorder";
      collectionId: string;
      itemIds: string[];
      baseItemIds: string[];
    }
  | {
      action: "move";
      collectionId: string;
      itemIds: string[];
      beforeItemId: unknown;
    }
  | { action: "remove"; collectionId: string; itemIds: string[] }
  | { action: "delete"; collectionId: string };

export const invalidCollection = (message: string) =>
  Object.assign(new Error(message), { status: 400 });

function collectionId(value: unknown): value is string {
  return (
    typeof value === "string" && /^(?:default|[0-9a-f-]{36})$/i.test(value)
  );
}

function requireCollectionId(value: unknown) {
  if (!collectionId(value)) throw invalidCollection("合集编号无效");
  return value;
}

function validItemId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export function selectedItemIds(
  value: unknown,
  message = "每次请选择 1 到 500 项收藏",
) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 500 ||
    !value.every(validItemId)
  ) {
    throw invalidCollection(message);
  }
  return [...new Set(value)];
}

function validOrder(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 50000 &&
    value.every(validItemId) &&
    new Set(value).size === value.length
  );
}

export function parseCollectionCommand(value: unknown): CollectionCommand {
  const input = (value ?? {}) as Record<string, unknown>;
  const { action } = input;
  switch (action) {
    case "create":
    case "rename": {
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (
        !name ||
        [...name].length > 40 ||
        /[\u0000-\u001f\u007f]/.test(String(input.name))
      ) {
        throw invalidCollection("合集名称应为 1 到 40 个字符");
      }
      return {
        action,
        collectionId: requireCollectionId(input.collectionId),
        name,
      };
    }
    case "membership": {
      const itemIds = selectedItemIds(input.itemIds);
      const { collectionIds, mode } = input;
      if (
        !Array.isArray(collectionIds) ||
        collectionIds.length > 100 ||
        !collectionIds.every(collectionId) ||
        (mode !== "add" && mode !== "replace")
      ) {
        throw invalidCollection("请选择有效的收藏合集");
      }
      return { action, itemIds, collectionIds, mode };
    }
    case "reorder": {
      const { itemIds, baseItemIds } = input;
      if (
        !validOrder(itemIds) ||
        !validOrder(baseItemIds) ||
        itemIds.length !== baseItemIds.length
      ) {
        throw invalidCollection("合集排序参数无效");
      }
      const original = new Set(baseItemIds);
      if (!itemIds.every((id) => original.has(id)))
        throw invalidCollection("合集排序参数无效");
      return {
        action,
        collectionId: requireCollectionId(input.collectionId),
        itemIds,
        baseItemIds,
      };
    }
    case "move":
    case "remove": {
      const itemIds = selectedItemIds(input.itemIds);
      const id = requireCollectionId(input.collectionId);
      return action === "move"
        ? {
            action,
            collectionId: id,
            itemIds,
            beforeItemId: input.beforeItemId,
          }
        : { action, collectionId: id, itemIds };
    }
    case "delete":
      return { action, collectionId: requireCollectionId(input.collectionId) };
    default:
      throw invalidCollection("合集操作无效");
  }
}
