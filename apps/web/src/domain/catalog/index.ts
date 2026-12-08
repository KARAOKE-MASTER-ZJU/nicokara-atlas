import { categoryTree } from "./categories.ts";
import type { CategoryNode } from "./categories.ts";
import { catalogFacets, resourceFacets, songFacets } from "./facets.ts";
import type { Facet } from "./facets.ts";
import type { CatalogSnapshot, Category, Resource, Song } from "./model.ts";
import { foldText } from "./text.ts";

export interface CatalogIndex {
  readonly snapshot: CatalogSnapshot;
  readonly categories: ReadonlyMap<string, Category>;
  // 分类按树先序展开（侧栏和分类选择器用）
  readonly tree: readonly CategoryNode[];
  // 侧栏的全部筛选项，以及每首歌、每条资源自身带的筛选项
  readonly facets: ReadonlyMap<string, Facet>;
  readonly songFacets: ReadonlyMap<string, ReadonlySet<string>>;
  readonly resourceFacets: ReadonlyMap<string, ReadonlySet<string>>;
  readonly songs: ReadonlyMap<string, Song>;
  readonly resourcesBySong: ReadonlyMap<string, readonly Resource[]>;
  // 歌曲 id 与资源 id 都映射到所在卡片的 id（未挂歌的资源即自身）
  readonly songIdByItem: ReadonlyMap<string, string>;
  readonly songTitles: ReadonlyMap<string, string>;
  // 曲名、演唱者、别名与关键词合在一起，供搜索匹配
  readonly songText: ReadonlyMap<string, string>;
  // 资源标题、分 P 标题、B 站视频标签与关键词，供搜索匹配
  readonly resourceTitles: ReadonlyMap<string, string>;
}

/** 卡片 id：挂了歌的资源归到歌曲，未挂歌的资源自成一张 */
export const cardOf = (video: Resource) => video.songId ?? video.id;

export function indexCatalog(snapshot: CatalogSnapshot): CatalogIndex {
  const resourcesBySong = new Map<string, Resource[]>();
  const songIdByItem = new Map(
    snapshot.songs.map((song) => [song.id, song.id]),
  );
  const recorded = new Set<string>();
  for (const video of snapshot.videos) {
    if (video.songId && video.available) recorded.add(video.songId);
    const card = cardOf(video);
    songIdByItem.set(video.id, card);
    const group = resourcesBySong.get(card);
    if (group) group.push(video);
    else resourcesBySong.set(card, [video]);
  }
  const categories = new Map(
    snapshot.categories.map((category) => [category.id, category]),
  );
  return {
    snapshot,
    categories,
    tree: categoryTree(snapshot.categories),
    facets: catalogFacets(snapshot),
    songFacets: new Map(
      snapshot.songs.map((song) => [
        song.id,
        songFacets(song, categories, recorded.has(song.id)),
      ]),
    ),
    resourceFacets: new Map(
      snapshot.videos.map((video) => [video.id, resourceFacets(video)]),
    ),
    songs: new Map(snapshot.songs.map((song) => [song.id, song])),
    resourcesBySong,
    songIdByItem,
    songTitles: new Map(
      snapshot.songs.map((song) => [song.id, foldText(song.title)]),
    ),
    songText: new Map(
      snapshot.songs.map((song) => [
        song.id,
        foldText(
          [
            song.title,
            song.artist,
            ...song.aliases,
            ...(song.keywords ?? []),
          ].join(" "),
        ),
      ]),
    ),
    resourceTitles: new Map(
      snapshot.videos.map((video) => [
        video.id,
        foldText(
          [
            video.title,
            video.partTitle,
            ...(video.sourceTags ?? []),
            ...(video.keywords ?? []),
          ].join(" "),
        ),
      ]),
    ),
  };
}
