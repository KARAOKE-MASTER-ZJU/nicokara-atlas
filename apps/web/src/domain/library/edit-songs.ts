import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { LibraryDraft } from "./document.ts";
import { normalizeTagList } from "./tag-list.ts";

export interface SongNames {
  title: string;
  artists: string[];
  aliases: string[];
  keywords: string[];
}

export function editableNames(data: LibraryDraft, id: string): SongNames {
  const song = data.songs.find((item) => item.id === id);
  return {
    title: song?.title ?? "",
    artists: [...(song?.artists ?? [])],
    aliases: [...(song?.aliases ?? [])],
    keywords: [...(song?.keywords ?? [])],
  };
}

/** 资源的关键词（只用于搜索） */
export function editableKeywords(data: LibraryDraft, id: string) {
  const video = data.videos.find((item) => item.id === id);
  return { keywords: [...(video?.keywords ?? [])] };
}

export function setVideoKeywords(
  data: LibraryDraft,
  id: string,
  values: { keywords: readonly string[] },
) {
  const video = data.videos.find((item) => item.id === id);
  if (!video) throw new Error("资源已不存在，请刷新后重试");
  video.keywords = normalizeTagList(values.keywords);
}

/** 修改歌名、演唱者、别名与关键词 */
export function renameSong(data: LibraryDraft, id: string, names: SongNames) {
  const song = data.songs.find((item) => item.id === id);
  if (!song) throw new Error("歌曲已不存在，请刷新后重试");
  const title = names.title.trim();
  if (!title) throw new Error("请填写歌名");
  song.title = title;
  song.artists = normalizeTagList(names.artists);
  song.aliases = normalizeTagList(names.aliases);
  song.keywords = normalizeTagList(names.keywords);
}

/**
 * 把一条未挂歌的资源建成一首新歌并挂上；歌名先用分 P 标题或视频标题，之后可以改
 * @returns 新歌曲
 */
export function createSongFromVideo(
  data: LibraryDraft,
  videoId: string,
  id: string,
) {
  const video = data.videos.find((item) => item.id === videoId);
  if (!video) throw new Error("资源已不存在，请刷新后重试");
  if (video.songId) throw new Error("该资源已关联歌曲");
  const song = {
    id,
    title: (video.partTitle || video.title).trim(),
    artists: [],
    aliases: [],
    keywords: [],
    groupId: null,
    note: "",
    // 人新建的直接算已审核（docs/redesign.md §4）
    status: "active" as const,
    categoryIds: [],
    updatedAt: "",
  };
  data.songs.push(song);
  video.songId = id;
  return song;
}

/** 选中项对应要删除的歌曲与资源；歌曲上的资源自己没被选中就不删 */
export function deletionFor(data: LibraryDraft, picks: readonly CatalogPick[]) {
  const pickedSongs = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const pickedVideos = new Set(
    picks.filter((item) => item.kind === "video").map((item) => item.id),
  );
  const songs = new Set(
    data.songs
      .filter((song) => pickedSongs.has(song.id))
      .map((song) => song.id),
  );
  const videos = new Set(
    data.videos
      .filter(
        (video) =>
          pickedVideos.has(video.id) ||
          // 未挂歌的资源卡片 id 就是资源 id
          pickedSongs.has(video.id),
      )
      .map((video) => video.id),
  );
  return { songs, videos };
}

/** 删除歌曲与资源；被删歌曲上留下的资源变成没挂歌的 */
export function deleteCatalogItems(
  data: LibraryDraft,
  groups: ReturnType<typeof deletionFor>,
) {
  data.songs = data.songs.filter((item) => !groups.songs.has(item.id));
  data.videos = data.videos.filter((item) => !groups.videos.has(item.id));
  for (const video of data.videos)
    if (video.songId && groups.songs.has(video.songId)) video.songId = null;
  return new Set([...groups.songs, ...groups.videos]);
}
