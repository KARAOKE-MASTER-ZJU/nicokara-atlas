import type { CatalogSnapshot, Resource, Song, Tag } from "./model.ts";
import { foldText } from "./text.ts";

export interface CatalogIndex {
  readonly snapshot: CatalogSnapshot;
  readonly tags: ReadonlyMap<string, Tag>;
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
  for (const video of snapshot.videos) {
    const card = cardOf(video);
    songIdByItem.set(video.id, card);
    const group = resourcesBySong.get(card);
    if (group) group.push(video);
    else resourcesBySong.set(card, [video]);
  }
  return {
    snapshot,
    tags: new Map(snapshot.tags.map((tag) => [tag.id, tag])),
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
