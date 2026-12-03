import { matchesSongTitle } from "@atlas/shared/rules/search-rules";
import type {
  CatalogSnapshot,
  Resource,
  Song,
} from "@/domain/catalog/model.ts";

export type ReviewTab = "unreviewed" | "reported" | "rejected";

export interface ReviewReport {
  readonly id: string;
  readonly videoId: string;
  readonly kind: string;
  readonly note: string;
}

export interface ReviewItem {
  readonly video: Resource;
  readonly song: Song | null;
  readonly reports: readonly ReviewReport[];
  // 未关联歌曲时，曲库中同名的歌（只看曲名与别名）
  readonly candidates: readonly Song[];
}

/**
 * 审核页的一个分类，最新收录的在前
 * - 待审核：未审核、且没有未处理报错的资源
 * - 被报错：有未处理报错的资源（不论审核状态）；处理完后，未审核的回到待审核
 * 一条资源只出现在一个分类里
 * - 已排除：被排除的资源，可以撤销排除
 * @param snapshot 含已排除记录的曲库（GET /api/library?all=1）
 */
export function reviewQueue(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
  tab: ReviewTab,
): ReviewItem[] {
  const songs = new Map(snapshot.songs.map((song) => [song.id, song]));
  const byVideo = new Map<string, ReviewReport[]>();
  for (const report of reports)
    byVideo.set(report.videoId, [
      ...(byVideo.get(report.videoId) ?? []),
      report,
    ]);
  const picked = snapshot.videos.filter((video) =>
    tab === "reported"
      ? byVideo.has(video.id)
      : tab === "rejected"
        ? video.review === "rejected"
        : video.review === "unreviewed" && !byVideo.has(video.id),
  );
  const choosable = snapshot.songs.filter((song) => song.review !== "rejected");
  return picked.reverse().map((video) => {
    const song = video.songId ? (songs.get(video.songId) ?? null) : null;
    const text = video.partTitle || video.title;
    return {
      video,
      song,
      reports: byVideo.get(video.id) ?? [],
      candidates: song
        ? []
        : choosable
            .filter((item) =>
              [item.title, ...item.aliases].some((name) =>
                matchesSongTitle(text, name),
              ),
            )
            .slice(0, 5),
    };
  });
}

/** 被排除的歌（「已排除」分类里与资源一起列出，可以撤销），后排除的在前 */
export function excludedSongs(snapshot: CatalogSnapshot) {
  return snapshot.songs.filter((song) => song.review === "rejected").reverse();
}

/** 各分类的数量，用于页签上的数字；已排除含歌曲与资源 */
export function reviewCounts(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
) {
  const reported = new Set(reports.map((report) => report.videoId));
  return {
    unreviewed: snapshot.videos.filter(
      (video) => video.review === "unreviewed" && !reported.has(video.id),
    ).length,
    reported: reported.size,
    rejected:
      snapshot.videos.filter((video) => video.review === "rejected").length +
      excludedSongs(snapshot).length,
  };
}
