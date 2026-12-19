import { formatArtists } from "@/domain/catalog/credits.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import type { LibraryDraft } from "./document.ts";

/** 按关键词查找可移入的歌曲（曲名、别名、演唱者） */
export function searchMoveTargets(
  data: Pick<CatalogSnapshot, "songs">,
  sourceId: string | null,
  search: string,
) {
  const fold = (value: string) => value.normalize("NFKC").toLowerCase();
  const terms = fold(search).trim().split(/\s+/u).filter(Boolean);
  return data.songs.flatMap((song) => {
    if (song.id === sourceId || song.unattached) return [];
    const words = fold(
      [
        song.title,
        ...song.aliases,
        ...(song.keywords ?? []),
        ...song.artists,
      ].join(" "),
    );
    return terms.every((term) => words.includes(term))
      ? [
          {
            id: song.id,
            label:
              song.title +
              " – " +
              (formatArtists(song.artists) || "尚未填写演唱者"),
          },
        ]
      : [];
  });
}

/**
 * 把资源挂到另一首歌，或传 null 取下成为未挂歌的资源
 * 同一个 BV 分 P 在库里只有一条，所以不会出现重复
 */
export function moveResource(
  data: LibraryDraft,
  videoId: string,
  targetId: string | null,
) {
  const video = data.videos.find((item) => item.id === videoId);
  if (!video) throw new Error("资源已不存在，请刷新后重试");
  if (video.songId === targetId) throw new Error("请选择其他歌曲");
  const song = targetId
    ? data.songs.find((item) => item.id === targetId)
    : null;
  if (targetId && !song) throw new Error("目标歌曲已不存在，请重新选择");
  video.songId = targetId;
  return song;
}
