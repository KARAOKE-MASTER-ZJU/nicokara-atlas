import { karaokeDoubts } from "@atlas/shared/rules/karaoke";
import type { KaraokeDoubt } from "@atlas/shared/rules/karaoke";
import {
  prepareSongName,
  songTitleMatcher,
} from "@atlas/shared/rules/search-rules";
import type {
  CatalogSnapshot,
  Resource,
  Song,
} from "@/domain/catalog/model.ts";

export const reviewTabs = [
  { id: "pending", label: "待入库" },
  { id: "unreviewed", label: "待审核" },
  { id: "reported", label: "被报错" },
  { id: "rejected", label: "已排除" },
] as const;
export type ReviewTab = (typeof reviewTabs)[number]["id"];

/**
 * 需要人看的原因（规则预审）：
 * - 待入库：为什么不像卡拉 OK（没有关键词、时长异常）
 * - 待审核：没关联到歌、人声没判断出来、时长异常、链接已失效；
 *   列表按缺得多少排序（见 reviewQueue），不分组
 */
export type ReviewReason = KaraokeDoubt | "unlinked" | "vocal" | "unavailable";
export const reasonNames: Record<ReviewReason, string> = {
  "no-keyword": "无卡拉 OK 关键词",
  duration: "时长异常",
  unlinked: "未关联歌曲",
  vocal: "未标注人声",
  unavailable: "链接已失效",
};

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
  readonly reasons: readonly ReviewReason[];
}

function reasonsOf(video: Resource, song: Song | null, tab: ReviewTab) {
  const doubts = karaokeDoubts(video);
  if (tab === "pending") return doubts;
  if (tab !== "unreviewed") return [];
  const reasons: ReviewReason[] = [];
  if (!song) reasons.push("unlinked");
  if (video.vocal === "unknown") reasons.push("vocal");
  if (doubts.includes("duration")) reasons.push("duration");
  if (!video.available) reasons.push("unavailable");
  return reasons;
}

function prepareCandidates(songs: readonly Song[]) {
  return songs
    .filter((song) => song.status !== "excluded")
    .map((song) => ({
      song,
      names: [song.title, ...song.aliases].map(prepareSongName),
    }));
}

/** 第一次显示同名候选时再整理曲名，同一份选歌列表中每个资源标题只匹配一次。 */
export function candidateLookup(songs: readonly Song[]) {
  let candidates: ReturnType<typeof prepareCandidates> | undefined;
  const cache = new Map<string, Song[]>();
  return (text: string) => {
    const previous = cache.get(text);
    if (previous) return previous;
    const result: Song[] = [];
    candidates ??= prepareCandidates(songs);
    const matches = songTitleMatcher(text);
    for (const { song, names } of candidates) {
      if (names.some(matches)) {
        result.push(song);
        if (result.length === 5) break;
      }
    }
    cache.set(text, result);
    return result;
  };
}

/**
 * 审核页的一个分类，最新收录的在前
 * - 待入库：收录时判断不太像卡拉 OK、还不显示的资源
 * - 待审核：未审核、且没有未处理报错的资源；按完整程度排序，缺得多的在前，
 *   一样多的新收录的在前
 * - 被报错：有未处理报错的资源（不论审核状态）；处理完后，未审核的回到待审核
 * 一条资源只出现在一个分类里
 * - 已排除：被排除的资源，可以撤销排除
 * @param snapshot 当前审核数据，已排除的分页数据按排除时间倒序传入
 */
export function reviewQueue(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
  tab: ReviewTab,
  candidatesFor = candidateLookup(snapshot.songs),
  sortByCompleteness = true,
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
      : tab === "rejected" || tab === "pending"
        ? video.status === tab
        : video.status === "unreviewed" && !byVideo.has(video.id),
  );
  const queue = (tab === "rejected" ? picked : picked.reverse()).map(
    (video) => {
      const song = video.songId ? (songs.get(video.songId) ?? null) : null;
      const text = video.partTitle || video.title;
      return {
        video,
        song,
        reports: byVideo.get(video.id) ?? [],
        reasons: reasonsOf(video, song, tab),
        get candidates() {
          return song ? [] : candidatesFor(text);
        },
      };
    },
  );
  if (tab !== "unreviewed" || !sortByCompleteness) return queue;
  // sort 是稳定的：权重相同时保持最新收录在前
  return queue.sort((a, b) => weightOf(b) - weightOf(a));
}

// 排序权重：缺的越要紧越靠前
const reasonWeight: Record<ReviewReason, number> = {
  unlinked: 3,
  unavailable: 3,
  "no-keyword": 2,
  duration: 2,
  vocal: 1,
};
const weightOf = (item: ReviewItem) =>
  item.reasons.reduce((sum, reason) => sum + reasonWeight[reason], 0);

/** 被排除的歌（「已排除」分类里与资源一起列出，可以撤销），后排除的在前 */
export function excludedSongs(snapshot: CatalogSnapshot) {
  return snapshot.songs.filter((song) => song.status === "excluded").reverse();
}

/** 各分类的数量，用于页签上的数字；已排除含歌曲与资源 */
export function reviewCounts(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
) {
  const reported = new Set(reports.map((report) => report.videoId));
  return {
    pending: snapshot.videos.filter((video) => video.status === "pending")
      .length,
    unreviewed: snapshot.videos.filter(
      (video) => video.status === "unreviewed" && !reported.has(video.id),
    ).length,
    reported: reported.size,
    rejected:
      snapshot.videos.filter((video) => video.status === "rejected").length +
      excludedSongs(snapshot).length,
  };
}
