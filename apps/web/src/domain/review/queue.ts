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
 * - 待审核：未审核的资源
 * - 被报错：有未处理报错的资源；报错与审核状态无关，由管理员标为已解决或忽略
 * - 已拒绝：被拒绝的资源，可以撤销拒绝
 * @param snapshot 含已拒绝记录的曲库（GET /api/library?all=1）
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
        : video.review === "unreviewed",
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

/** 各分类的数量，用于页签上的数字 */
export function reviewCounts(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
) {
  return {
    unreviewed: snapshot.videos.filter((video) => video.review === "unreviewed")
      .length,
    reported: new Set(reports.map((report) => report.videoId)).size,
    rejected: snapshot.videos.filter((video) => video.review === "rejected")
      .length,
  };
}
