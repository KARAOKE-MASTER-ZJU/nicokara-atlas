import { categoryTree } from "./categories.ts";
import type { CategoryNode } from "./categories.ts";
import { catalogFacets, resourceFacets, songFacets } from "./facets.ts";
import type { Facet } from "./facets.ts";
import type { CatalogSnapshot, Category, Resource, Song } from "./model.ts";
import { uploaderNames } from "./snapshot.ts";
import { foldText } from "./text.ts";

export interface SongSearchText {
  readonly title: string;
  readonly aliases: string;
  readonly artist: string;
  readonly categoriesAndKeywords: string;
}

export interface ResourceSearchText {
  readonly keywords: string;
  readonly titles: string;
  readonly uploaderAndTags: string;
}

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
  readonly songText: ReadonlyMap<string, SongSearchText>;
  readonly resourceText: ReadonlyMap<string, ResourceSearchText>;
}

// 先分别规范化，再用空格隔开，单个搜索词只能命中同一个名字或关键词。
const foldFields = (values: readonly string[]) =>
  values.map(foldText).join(" ");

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
  const categoryText = new Map(
    snapshot.categories.map((category) => [
      category.id,
      foldFields([category.name, ...category.aliases]),
    ]),
  );
  const uploaders = uploaderNames(snapshot);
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
    // 未挂歌的卡片借用了视频标题，只参与资源匹配。
    songText: new Map(
      snapshot.songs
        .filter((song) => !song.unattached)
        .map((song) => [
          song.id,
          {
            title: foldText(song.title),
            aliases: foldFields(song.aliases),
            artist: foldText(song.artist ?? ""),
            categoriesAndKeywords: [
              foldFields(song.keywords ?? []),
              ...song.categoryIds.map((id) => categoryText.get(id) ?? ""),
            ].join(" "),
          },
        ]),
    ),
    resourceText: new Map(
      snapshot.videos.map((video) => [
        video.id,
        {
          keywords: foldFields(video.keywords ?? []),
          titles: foldFields([video.title ?? "", video.partTitle ?? ""]),
          uploaderAndTags: foldFields([
            ...(video.sourceTags ?? []),
            video.uploaderMid === null
              ? ""
              : (uploaders.get(video.uploaderMid) ?? ""),
          ]),
        },
      ]),
    ),
  };
}
