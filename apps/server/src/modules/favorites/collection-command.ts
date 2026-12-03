// 收藏合集写操作指令联合类型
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

// 构造 400 状态码的合集参数校验错误
export const invalidCollection = (message: string) =>
  Object.assign(new Error(message), { status: 400 });

/**
 * 校验合集 ID 格式，仅允许 "default" 或 36 位 UUID
 * @param value 待校验的值
 * @returns 是否为合法合集 ID
 */
function collectionId(value: unknown): value is string {
  return (
    typeof value === "string" && /^(?:default|[0-9a-f-]{36})$/i.test(value)
  );
}

/**
 * 校验并返回合法合集 ID，非法时抛出 400 错误
 * @param value 待校验的合集 ID
 * @returns 合法合集 ID 字符串
 */
function requireCollectionId(value: unknown) {
  if (!collectionId(value)) throw invalidCollection("合集编号无效");
  return value;
}

/**
 * 校验单个收藏条目 ID 为 1 到 256 字符的非空字符串
 * @param value 待校验的条目 ID
 * @returns 是否合法
 */
function validItemId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

/**
 * 校验并去重批量选择的收藏条目 ID（限 1 到 500 项）
 * @param value 待校验的条目 ID 数组
 * @param message 校验失败时的错误提示
 * @returns 去重后的条目 ID 数组
 */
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

/**
 * 校验全量排序条目列表：元素合法、无重复且不超过 50000 项
 * @param value 待校验的条目顺序数组
 * @returns 是否为合法排序列表
 */
function validOrder(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 50000 &&
    value.every(validItemId) &&
    new Set(value).size === value.length
  );
}

/**
 * 将原始请求体解析并校验为强类型的收藏合集写操作指令
 * @param value 客户端提交的原始指令对象
 * @returns 校验通过的 CollectionCommand
 */
export function parseCollectionCommand(value: unknown): CollectionCommand {
  const input = (value ?? {}) as Record<string, unknown>;
  const { action } = input;
  switch (action) {
    case "create":
    case "rename": {
      // 名称去首尾空白后须为 1~40 个字符，且不得含控制字符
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
      // 校验新顺序与基准顺序必须互为排列（长度相等且集合一致）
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
