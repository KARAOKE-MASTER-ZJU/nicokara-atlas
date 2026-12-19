import type {
  Artist,
  CatalogSnapshot,
  Category,
  Resource,
  Song,
} from "@/domain/catalog/model.ts";

type Editable<T> = { -readonly [K in keyof T]: T[K] };

export type EditingCategory = Omit<Editable<Category>, "aliases"> & {
  aliases: string[];
};
export type EditingArtist = Omit<Editable<Artist>, "aliases"> & {
  aliases: string[];
};
export type EditingSong = Omit<
  Editable<Song>,
  "artists" | "aliases" | "keywords" | "categoryIds"
> & {
  artists: string[];
  aliases: string[];
  keywords: string[];
  categoryIds: string[];
};
export type EditingResource = Omit<Editable<Resource>, "keywords"> & {
  keywords: string[];
};

export interface LibraryDraft {
  categories: EditingCategory[];
  artists: EditingArtist[];
  songs: EditingSong[];
  videos: EditingResource[];
}

/** 从服务器读到的原始曲库（不含展示用的卡片）复制出可编辑的草稿 */
export function draftFrom(
  snapshot: CatalogSnapshot | LibraryDraft,
): LibraryDraft {
  return structuredClone({
    categories: [...snapshot.categories],
    artists: [...(snapshot.artists ?? [])],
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
  categories: data.categories,
  artists: data.artists,
  songs: data.songs,
  videos: data.videos,
  uploaders,
});

/** 新记录的 id，与服务器的格式一致 */
export function localId(prefix: "s" | "v" | "c" | "a") {
  return prefix + "_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}
