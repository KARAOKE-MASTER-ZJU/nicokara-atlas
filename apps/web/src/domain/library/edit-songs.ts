import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type { LibraryDraft } from "./document.ts";

export interface SongNames {
  title: string;
  artists: string;
  aliases: string;
  keywords: string;
}

/** 含顿号或引号的署名写成带引号的文字，编辑后仍能还原为同一项。 */
function formatWords(words: readonly string[]) {
  return words
    .map((word) => (/[、"\r\n]/u.test(word) ? JSON.stringify(word) : word))
    .join("、");
}

/** 读取顿号或换行分隔的输入。完整的引号项沿用搜索框的双引号和反斜杠写法。 */
export function splitWords(input: string) {
  const words = new Set<string>();
  let rest = input.trim();
  while (rest) {
    const quoted = /^("(?:\\.|[^"\\])*")[^\S\r\n]*(?=[、\r\n]|$)/u.exec(rest);
    const separator = quoted ? quoted[0].length : rest.search(/[、\r\n]/u);
    const end = separator < 0 ? rest.length : separator;
    let word = rest.slice(0, end).trim();
    if (quoted) {
      try {
        word = (JSON.parse(quoted[1]!) as string).trim();
      } catch {
        // 手写的反斜杠也可以是名字的一部分。
        word = quoted[1]!.slice(1, -1).trim();
      }
    }
    if (word) words.add(word);
    rest = rest.slice(end + 1).trimStart();
  }
  return [...words];
}

export function editableNames(data: LibraryDraft, id: string): SongNames {
  const song = data.songs.find((item) => item.id === id);
  return {
    title: song?.title ?? "",
    artists: formatWords(song?.artists ?? []),
    aliases: formatWords(song?.aliases ?? []),
    keywords: formatWords(song?.keywords ?? []),
  };
}

/** 资源的关键词（只用于搜索），以「、」分隔 */
export function editableKeywords(data: LibraryDraft, id: string) {
  const video = data.videos.find((item) => item.id === id);
  return { keywords: formatWords(video?.keywords ?? []) };
}

export function setVideoKeywords(
  data: LibraryDraft,
  id: string,
  values: { keywords: string },
) {
  const video = data.videos.find((item) => item.id === id);
  if (!video) throw new Error("资源已不存在，请刷新后重试");
  video.keywords = splitWords(values.keywords);
}

/** 修改歌名、演唱者、别名与关键词（多项用顿号分隔） */
export function renameSong(data: LibraryDraft, id: string, names: SongNames) {
  const song = data.songs.find((item) => item.id === id);
  if (!song) throw new Error("歌曲已不存在，请刷新后重试");
  const title = names.title.trim();
  if (!title) throw new Error("请填写歌名");
  song.title = title;
  song.artists = splitWords(names.artists);
  song.aliases = splitWords(names.aliases);
  song.keywords = splitWords(names.keywords);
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

/**
 * 排除选中的歌（管理员）：被排除的歌不在曲库里显示，编号保留，不会再被导入；可以在审核页撤销。
 * 歌上还挂着资源时不排除，先把资源移到别的歌上
 * @returns 排除的歌曲数
 */
export function excludeSongs(
  data: LibraryDraft,
  picks: readonly CatalogPick[],
) {
  const picked = new Set(
    picks.filter((item) => item.kind === "track").map((item) => item.id),
  );
  const songs = data.songs.filter(
    (song) => picked.has(song.id) && song.status !== "excluded",
  );
  if (!songs.length) throw new Error("请先选择要排除的歌曲");
  const busy = songs.filter((song) =>
    data.videos.some(
      (video) => video.songId === song.id && video.status !== "rejected",
    ),
  );
  if (busy.length)
    throw new Error(
      "「" +
        busy[0]!.title +
        "」" +
        (busy.length > 1 ? "等 " + busy.length + " 首歌" : "") +
        "上还挂着资源，先把资源移到别的歌上再排除",
    );
  for (const song of songs) song.status = "excluded";
  return songs.length;
}
