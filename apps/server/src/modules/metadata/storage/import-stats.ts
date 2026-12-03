import type { LibraryData } from "@/modules/library/model.js";

/**
 * 规范化待比较的值（排序对象键及无序集合字段），消除合并过程中标签顺序抖动带来的误报
 * @param value 任意字段值
 * @param key 当前字段名
 * @returns 规范化后的可比较结构
 */
function normalized(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalized(item));
    return ["tagIds", "additionalIds", "aliases"].includes(key)
      ? items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : items;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          normalized((value as Record<string, unknown>)[key], key),
        ]),
    );
  return value;
}

/**
 * 统计导入前后已有曲目与版本的实际业务字段变更（仅统计已存在实体的修改，忽略纯顺序差异）
 * @param before 导入前的曲库快照
 * @param after 导入后的曲库快照
 * @returns 发生变更的曲目/版本数量及逐条变更字段明细
 */
export function finalImportUpdates(before: LibraryData, after: LibraryData) {
  const changes = (kind: "tracks" | "versions") => {
    const old = new Map(before[kind].map((item) => [item.id, item]));
    return after[kind].flatMap((item) => {
      const prior = old.get(item.id);
      if (!prior) return [];
      const fields = [
        ...new Set([...Object.keys(prior), ...Object.keys(item)]),
      ].filter(
        (key) =>
          JSON.stringify(
            normalized((prior as unknown as Record<string, unknown>)[key], key),
          ) !==
          JSON.stringify(
            normalized((item as unknown as Record<string, unknown>)[key], key),
          ),
      );
      return fields.length ? [{ id: item.id, fields }] : [];
    });
  };
  const trackChanges = changes("tracks");
  const versionChanges = changes("versions");
  return {
    updatedTracks: trackChanges.length,
    updatedVersions: versionChanges.length,
    trackChanges,
    versionChanges,
  };
}
