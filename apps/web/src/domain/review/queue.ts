import { karaokeDoubts } from "@atlas/shared/rules/karaoke";
import type { KaraokeDoubt } from "@atlas/shared/rules/karaoke";
import { candidateLookup } from "@atlas/shared/rules/song-candidates";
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

export interface ReviewTabActions {
  readonly approve: boolean;
  readonly stage: boolean;
  readonly reject: boolean;
  readonly ignore: boolean;
  readonly resolve: boolean;
  readonly restore: boolean;
}

/** 各审核分类当前账号可用的操作：普通账号能通过与转待审核，其余需整理权限 */
export function reviewTabActions(
  tab: ReviewTab,
  canCurate: boolean,
): ReviewTabActions {
  const incoming = tab === "pending" || tab === "unreviewed";
  return {
    approve: incoming,
    stage: tab === "pending",
    reject: incoming && canCurate,
    ignore: incoming && canCurate,
    resolve: tab === "reported" && canCurate,
    restore: tab === "rejected" && canCurate,
  };
}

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

export { candidateLookup };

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
      return {
        video,
        song,
        reports: byVideo.get(video.id) ?? [],
        reasons: reasonsOf(video, song, tab),
        get candidates() {
          return song ? [] : candidatesFor(video.title, video.partTitle);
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

/** 顶部导航栏「审核」角标：待入库、待审核与被报错资源去重后的总数，与服务端 reviewTotal 一致 */
export function reviewBadgeTotal(
  snapshot: CatalogSnapshot,
  reports: readonly ReviewReport[],
) {
  const reported = new Set(reports.map((report) => report.videoId));
  return snapshot.videos.filter(
    (video) =>
      video.status === "pending" ||
      video.status === "unreviewed" ||
      (video.status !== "rejected" && reported.has(video.id)),
  ).length;
}

/**
 * 审核页实际使用的数据。队列首次载入完成之前只用队列本身（这时是空的），不并入本地公开曲库，
 * 否则待审核的资源会先于待入库、被报错的资源和计数出现，和骨架一起显示。
 */
export function reviewSnapshot(
  loaded: boolean,
  queue: CatalogSnapshot,
  queueVersion: string,
  written: ReadonlyMap<string, string>,
  library: CatalogSnapshot,
): CatalogSnapshot {
  return loaded
    ? mergeReviewSnapshot(queue, queueVersion, written, library)
    : queue;
}

/**
 * 审核数据 = 审核队列 + 本地公开曲库里的待审核资源。
 *
 * 队列接口只返回待入库和被报错的资源（未审核的在公开曲库里，不再重复下载）。两边各有版本：
 * 同一条记录以较新的一边为准——队列里的行属于队列读取时的版本，本页保存过的行属于保存回执的版本
 * （`written`），公开曲库的行属于曲库版本。本页刚删除（忽略）的资源不在队列里，`written` 比曲库新时
 * 曲库里的旧行也不再列出。
 *
 * 列表顺序：队列里有的按队列顺序（最早收录在前），其余按公开曲库的顺序接在后面。
 * @param queue 队列数据（含本页保存后的记录与已排除分页）
 * @param queueVersion 队列读取时的版本
 * @param written 本页保存过的记录 ID → 保存回执的版本
 * @param library 本地公开曲库
 */
export function mergeReviewSnapshot(
  queue: CatalogSnapshot,
  queueVersion: string,
  written: ReadonlyMap<string, string>,
  library: CatalogSnapshot,
): CatalogSnapshot {
  const libraryVersion = BigInt(library.version);
  const queueIsNewer = (id: string) =>
    BigInt(written.get(id) ?? queueVersion) > libraryVersion;
  const writtenAfterLibrary = (id: string) => {
    const version = written.get(id);
    return version !== undefined && BigInt(version) > libraryVersion;
  };

  const libraryVideos = new Map(library.videos.map((v) => [v.id, v]));
  const queued = new Set(queue.videos.map((v) => v.id));
  const videos = queue.videos.map((video) => {
    const public_ = libraryVideos.get(video.id);
    return public_ && !queueIsNewer(video.id) ? public_ : video;
  });
  for (const video of library.videos)
    if (
      video.status === "unreviewed" &&
      !queued.has(video.id) &&
      !writtenAfterLibrary(video.id)
    )
      videos.push(video);

  const songs = new Map(library.songs.map((song) => [song.id, song]));
  for (const song of queue.songs)
    if (!songs.has(song.id) || queueIsNewer(song.id)) songs.set(song.id, song);

  const uploaders = new Map(library.uploaders.map((u) => [u.mid, u]));
  for (const uploader of queue.uploaders) uploaders.set(uploader.mid, uploader);

  return {
    ...queue,
    version:
      BigInt(queue.version) > libraryVersion ? queue.version : library.version,
    songs: [...songs.values()],
    videos,
    uploaders: [...uploaders.values()],
  };
}
