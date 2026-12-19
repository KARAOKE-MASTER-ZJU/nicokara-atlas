/** 与服务端 parseUniqueTexts 一致的单字段上限 */
export const TAG_MAX_ITEMS = 50;
export const TAG_MAX_LENGTH = 200;

/** 去除首尾空白、去掉空项并按首次出现顺序去重 */
export function normalizeTagList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const value = raw.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export type AppendTagResult =
  | { readonly status: "empty"; readonly items: readonly string[] }
  | { readonly status: "added"; readonly items: string[] }
  | {
      readonly status: "duplicate";
      readonly index: number;
      readonly items: readonly string[];
    }
  | { readonly status: "too-long"; readonly items: readonly string[] }
  | { readonly status: "limit"; readonly items: readonly string[] };

/** 把当前输入作为一整项追加进列表；不做任何分隔符拆分 */
export function appendTag(
  items: readonly string[],
  raw: string,
  limits: { maxItems?: number; maxLength?: number } = {},
): AppendTagResult {
  const maxItems = limits.maxItems ?? TAG_MAX_ITEMS;
  const maxLength = limits.maxLength ?? TAG_MAX_LENGTH;
  const value = raw.trim();
  if (!value) return { status: "empty", items };
  if (value.length > maxLength) return { status: "too-long", items };
  const duplicateIndex = items.indexOf(value);
  if (duplicateIndex !== -1)
    return { status: "duplicate", index: duplicateIndex, items };
  if (items.length >= maxItems) return { status: "limit", items };
  return { status: "added", items: [...items, value] };
}

/** 调整有序列表中的位置（用于演唱者按署名顺序保存） */
export function moveTag(
  items: readonly string[],
  from: number,
  to: number,
): string[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  )
    return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** 粘贴内容含换行时压成空格，保持单段文本不拆成多项 */
export function flattenPastedText(text: string): string {
  return text.replace(/\r?\n+/g, " ");
}
