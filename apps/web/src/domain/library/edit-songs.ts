import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { LibraryDraft } from "./document.ts";

export interface SongNames {
  title: string;
  artist: string;
  aliases: string;
}

export function editableNames(data: LibraryDraft, id: string): SongNames {
  const song = data.songs.find((item) => item.id === id);
  return {
    title: song?.title ?? "",
    artist: song?.artist ?? "",
    aliases: song?.aliases.join("、") ?? "",
  };
}

/** 修改歌名、演唱者与别名（别名以「、」分隔） */
export function renameSong(data: LibraryDraft, id: string, names: SongNames) {
  const song = data.songs.find((item) => item.id === id);
  if (!song) throw new Error("歌曲已不存在，请刷新后重试");
  const title = names.title.trim();
  if (!title) throw new Error("请填写歌名");
  song.title = title;
  song.artist = names.artist
    .split("、")
    .map((name) => name.trim())
    .filter(Boolean)
    .join("、");
  song.aliases = [
    ...new Set(
      names.aliases
        .split("、")
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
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
  if (video.songId) throw new Error("这个资源已经挂在歌曲下");
  const song = {
    id,
    title: (video.partTitle || video.title).trim(),
    artist: "",
    aliases: [],
    groupId: null,
    note: "",
    // 实际状态由服务器按账号决定：管理员新建的直接算已审核
    review: "unreviewed" as const,
    tagIds: [],
    updatedAt: "",
  };
  data.songs.push(song);
  video.songId = id;
  return song;
}

/**
 * 批量审核选中的资源（选中歌曲时包括它的全部资源）
 * @returns 改动的资源数
 */
export function reviewVideos(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
  review: "reviewed" | "rejected",
) {
  const cards = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const videos = new Set(
    picks.filter((item) => item.kind === "video").map((item) => item.id),
  );
  let changed = 0;
  for (const video of data.videos) {
    const picked =
      videos.has(video.id) ||
      cards.has(video.id) ||
      (video.songId !== null && cards.has(video.songId));
    if (picked && video.review !== review) {
      video.review = review;
      changed++;
    }
  }
  return changed;
}

/** 选中项对应要删除的歌曲与资源：删除歌曲时连同它的资源一起删除 */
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
          pickedSongs.has(video.id) ||
          (video.songId !== null && songs.has(video.songId)),
      )
      .map((video) => video.id),
  );
  return { songs, videos };
}

export function deleteCatalogItems(
  data: LibraryDraft,
  groups: ReturnType<typeof deletionFor>,
) {
  data.songs = data.songs.filter((item) => !groups.songs.has(item.id));
  data.videos = data.videos.filter((item) => !groups.videos.has(item.id));
  return new Set([...groups.songs, ...groups.videos]);
}
