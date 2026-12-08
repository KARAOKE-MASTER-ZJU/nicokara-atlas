import type { TagKind } from "@atlas/shared/rules/catalog";
import type {
  CatalogSnapshot,
  Resource,
  Song,
  Tag,
} from "@/domain/catalog/model.ts";

type Editable<T> = { -readonly [K in keyof T]: T[K] };

// 新建的标签在第一次挂上歌曲或资源前还没有范围；草稿里只有服务器存的标签（没有派生的 UP 主标签）
export type EditingTag = Omit<Editable<Tag>, "scope" | "aliases" | "kind"> & {
  scope: Tag["scope"] | null;
  aliases: string[];
  kind: TagKind;
};
export type EditingSong = Omit<
  Editable<Song>,
  "aliases" | "keywords" | "tagIds"
> & {
  aliases: string[];
  keywords: string[];
  tagIds: string[];
};
export type EditingResource = Omit<
  Editable<Resource>,
  "keywords" | "tagIds"
> & {
  keywords: string[];
  tagIds: string[];
};

export interface LibraryDraft {
  tags: EditingTag[];
  songs: EditingSong[];
  videos: EditingResource[];
}

/** 从服务器读到的原始曲库（不含展示用的派生标签与卡片）复制出可编辑的草稿 */
export function draftFrom(
  snapshot: CatalogSnapshot | LibraryDraft,
): LibraryDraft {
  return structuredClone({
    tags: [...snapshot.tags],
    songs: [...snapshot.songs],
    videos: [...snapshot.videos],
  }) as LibraryDraft;
}

/** 把草稿当作快照交给展示与搜索使用；UP 主名字来自 B 站，不在草稿里，沿用读到的 */
export const draftSnapshot = (
  data: LibraryDraft,
  version: string,
  uploaders: CatalogSnapshot["uploaders"],
): CatalogSnapshot => ({
  version,
  tags: data.tags.map((tag) => ({ ...tag, scope: tag.scope ?? "song" })),
  songs: data.songs,
  videos: data.videos,
  uploaders,
});

/** 新记录的 id，与服务器的格式一致 */
export function localId(prefix: "s" | "v" | "t") {
  return prefix + "_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}
