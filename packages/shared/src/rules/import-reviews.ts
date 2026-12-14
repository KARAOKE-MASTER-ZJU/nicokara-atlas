const kinds = {
  missing_artist: { label: "没有演唱者", section: "reviews" },
  no_vocal_version: { label: "没有带演唱者的版本", section: "reviews" },
  unknown_category: { label: "分类不明", section: "reviews" },
  ambiguous_match: { label: "跨来源对上了多首", section: "reviews" },
  imported_without_artist: { label: "缺少演唱者", section: "incomplete" },
  duplicate_entry: { label: "来源里重复录入", section: "automatic" },
  duplicate_ref: { label: "编号重复", section: "automatic" },
  type_conflict: { label: "原创 / 翻唱判断不一致", section: "automatic" },
} as const;

export const importedWithoutArtistSource = {
  id: "imas",
  refPrefix: "fujiwarahaji:music:",
} as const;

export type ImportReviewKind = keyof typeof kinds;
export const automaticImportReviewKinds = Object.entries(kinds)
  .filter(([, definition]) => definition.section === "automatic")
  .map(([kind]) => kind);

export function importReviewDefinition(kind: unknown) {
  if (typeof kind === "string" && Object.hasOwn(kinds, kind))
    return kinds[kind as ImportReviewKind];
}
export function importReviewLabel(kind: string) {
  return importReviewDefinition(kind)?.label ?? "需人工核对";
}
