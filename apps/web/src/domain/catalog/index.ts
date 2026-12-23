import { categoryTree } from "./categories.ts";
import type { CategoryNode } from "./categories.ts";
import { catalogFacets, resourceFacets, songFacets } from "./facets.ts";
import type { Facet } from "./facets.ts";
import type { CatalogSnapshot, Category, Resource, Song } from "./model.ts";
import { uploaderNames } from "./snapshot.ts";
import {
  artistNameKey,
  compactText,
  exactName,
  foldPhrase,
  foldText,
} from "./text.ts";

export interface IndexedText {
  readonly word: string;
  readonly phrase: string;
}

export interface SongSearchText {
  readonly title: IndexedText;
  readonly aliases: IndexedText;
  readonly artists: IndexedText;
  readonly artistKeys: ReadonlySet<string>;
  readonly categoriesAndKeywords: IndexedText;
}

export interface ResourceSearchText {
  readonly keywords: IndexedText;
  readonly titles: IndexedText;
  readonly uploaderAndTags: IndexedText;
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
  // 没有搜索词时的列表顺序；snapshot.songs 保持服务器的入库先后，增量同步按它定位
  readonly songsByTitle: readonly Song[];
  readonly resourcesBySong: ReadonlyMap<string, readonly Resource[]>;
  // 歌曲 id 与资源 id 都映射到所在卡片的 id（未挂歌的资源即自身）
  readonly songIdByItem: ReadonlyMap<string, string>;
  readonly categoryByName: ReadonlyMap<string, string>;
  readonly artistAliases: ReadonlyMap<string, readonly string[]>;
  readonly uploaderByMid: ReadonlyMap<number, string>;
  readonly songText: ReadonlyMap<string, SongSearchText>;
  readonly resourceText: ReadonlyMap<string, ResourceSearchText>;
}

// 字段间用分隔符隔开，带引号的整段查询不会从一个别名跨到另一个别名。
function indexText(
  values: readonly string[],
  folded?: readonly string[],
): IndexedText {
  const parts = values.map(foldPhrase);
  if (folded) parts.push(...folded);
  const phrase = parts.join("\0");
  return { word: compactText(phrase), phrase };
}

/**
 * 按曲名排，全半角、大小写、片假名平假名不同的算同名；同名的保持入库先后。
 * 未挂歌的卡片以视频标题为名，排在所有歌之后，不混进歌名里。
 * 曲库没有读音，汉字和其他字符一样按字符编码排，各浏览器结果一致
 * @param titles 编辑期间传进入编辑时的曲名（歌曲 id → 曲名），改了曲名的歌留在原位；
 *   新建的歌不在其中，按新建先后排在原有的歌之后
 */
function sortByTitle(
  songs: readonly Song[],
  titles?: ReadonlyMap<string, string>,
) {
  return songs
    .map((song) => {
      const title =
        titles && !song.unattached ? titles.get(song.id) : song.title;
      return {
        song,
        group: song.unattached ? 2 : title === undefined ? 1 : 0,
        key: foldText(title ?? ""),
      };
    })
    .sort(
      (a, b) =>
        a.group - b.group || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    )
    .map(({ song }) => song);
}

/** 卡片 id：挂了歌的资源归到歌曲，未挂歌的资源自成一张 */
export const cardOf = (video: Resource) => video.songId ?? video.id;

export function indexCatalog(
  snapshot: CatalogSnapshot,
  titles?: ReadonlyMap<string, string>,
): CatalogIndex {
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
  const categoryByName = new Map<string, string>();
  const categoryText = new Map<string, string>();
  for (const category of snapshot.categories) {
    const names = [category.name, ...category.aliases];
    categoryText.set(category.id, names.map(foldPhrase).join("\0"));
    for (const name of names) categoryByName.set(exactName(name), category.id);
  }
  const artistAliases = new Map<string, readonly string[]>();
  for (const artist of snapshot.artists ?? []) {
    const key = artistNameKey(artist.name);
    if (key && artist.aliases.length) artistAliases.set(key, artist.aliases);
  }
  const uploaders = uploaderNames(snapshot);
  return {
    snapshot,
    categories,
    categoryByName,
    artistAliases,
    uploaderByMid: new Map(
      [...uploaders].map(([mid, name]) => [mid, exactName(name)]),
    ),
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
    songsByTitle: sortByTitle(snapshot.songs, titles),
    resourcesBySong,
    songIdByItem,
    // 未挂歌的卡片借用了视频标题，只参与资源匹配。
    songText: new Map(
      snapshot.songs
        .filter((song) => !song.unattached)
        .map((song) => {
          const artistTerms = [
            ...song.artists,
            ...song.artists.flatMap(
              (credit) => artistAliases.get(artistNameKey(credit)) ?? [],
            ),
          ];
          return [
            song.id,
            {
              title: indexText([song.title]),
              aliases: indexText(song.aliases),
              artists: indexText(artistTerms),
              artistKeys: new Set(
                artistTerms.map(artistNameKey).filter(Boolean),
              ),
              categoriesAndKeywords: indexText(
                song.keywords ?? [],
                song.categoryIds.map((id) => categoryText.get(id) ?? ""),
              ),
            },
          ];
        }),
    ),
    resourceText: new Map(
      snapshot.videos.map((video) => [
        video.id,
        {
          keywords: indexText(video.keywords ?? []),
          titles: indexText([video.title ?? "", video.partTitle ?? ""]),
          uploaderAndTags: indexText([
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
