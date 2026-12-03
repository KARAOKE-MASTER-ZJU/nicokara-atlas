import type { LibraryData } from "@/modules/library/model.js";
import type { BilibiliPart, DetailedVideo } from "@atlas/bilibili";
import {
  planSourceImport,
  sourceCandidateQuery,
  sourceImportCandidates,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";

// 人工核对记录的处理状态
export type ReviewStatus = "pending" | "resolved" | "ignored";

// 送入人工核对队列的分 P 信息及候选曲目列表
export interface ReviewPart {
  part: BilibiliPart;
  candidateIds?: string[];
  reason?: string;
}

// 规则引擎产出的单个来源分 P 初步匹配结果
type SourcePart = ReturnType<typeof planSourceImport>[number];

// 分 P 最终去向：跳过、归入未分类、直接挂到歌曲，或转交人工核对
type PartDestination =
  | { kind: "skip" | "unclassified" }
  | { kind: "track"; trackId: string; versionId: string | null }
  | { kind: "review"; entry: ReviewPart };

// 预计算后的分 P 归属方案项
interface PlannedPart {
  entry: SourcePart;
  id: string;
  destination: PartDestination;
}

/**
 * 为未能直接确定歌曲的分 P 生成模糊候选，决定转人工核对还是归入「未归类」
 * @param data 当前曲库数据
 * @param item 完整 B 站视频元数据
 * @param entry 规则引擎产出的分 P 匹配项
 * @returns 分 P 的去向结果
 */
function unmatchedDestination(
  data: LibraryData,
  item: DetailedVideo,
  entry: SourcePart,
): PartDestination {
  // 通过模糊匹配提取相近歌名候选，并与规则引擎已有候选去重合并
  const suggestions = sourceImportCandidates(
    data.tracks,
    sourceCandidateQuery(item, entry.part),
    { automatic: true, versions: data.versions },
  );
  const candidateIds = [
    ...new Set([
      ...entry.candidateIds,
      ...suggestions.map((match) => match.track.id),
    ]),
  ];
  // 分词版、MV 合集和联动视频常包含多首歌，即使没有候选歌名也必须进入人工核对
  const needsReview = /(?:分词版|mv\s*&\s*live|live现场|cp联动)/iu.test(
    item.title,
  );
  if (!candidateIds.length && !needsReview && entry.status !== "review")
    return { kind: "unclassified" };
  return {
    kind: "review",
    entry: {
      ...entry,
      candidateIds,
      reason: entry.status === "review" ? entry.reason : "fuzzy",
    },
  };
}

/**
 * 对视频中符合收录条件的各分 P 预计算资源标识与初步归属方案
 * @param data 当前曲库数据
 * @param item 完整 B 站视频元数据
 * @returns 分 P 归属方案以及计算时的曲目与版本数量基线
 */
export function planVideoParts(data: LibraryData, item: DetailedVideo) {
  const existing = new Set(
    data.videos.map((video) => resourceIdentity(video.url)),
  );
  const parts = planSourceImport(data.tracks, item, data.versions).map(
    (entry): PlannedPart => {
      const id = importPartId(item, entry.part);
      // 规则明确匹配到歌曲与版本时直接走入库分支
      if (entry.trackId)
        return {
          entry,
          id,
          destination: {
            kind: "track",
            trackId: entry.trackId,
            versionId: entry.versionId,
          },
        };
      // 未直接匹配时：曲库已收录同标识分 P 则跳过，否则按候选与标题特征判定未归类或待核对
      const destination = existing.has(id)
        ? { kind: "skip" as const }
        : unmatchedDestination(data, item, entry);
      return { entry, id, destination };
    },
  );
  return {
    parts,
    trackCount: data.tracks.length,
    versionCount: data.versions.length,
  };
}

/**
 * 结合人工核对历史状态与本轮曲库新增变化，确定分 P 写入时的最终去向
 * @param data 当前事务内的曲库数据
 * @param item 完整 B 站视频元数据
 * @param part 预计算的分 P 归属项
 * @param catalogExtended 同视频前面分 P 是否新增了曲目或演唱版本
 * @param status 该分 P 在核对表中的已有状态
 * @returns 最终执行的分 P 去向
 */
export function choosePartDestination(
  data: LibraryData,
  item: DetailedVideo,
  part: PlannedPart,
  catalogExtended: boolean,
  status?: ReviewStatus,
): PartDestination {
  // 正在等待人工核对（pending）或已被明确忽略（ignored）的分 P 直接跳过
  if (status && status !== "resolved") return { kind: "skip" };
  const alreadyAdded = data.videos.some(
    (video) => resourceIdentity(video.url) === part.id,
  );
  // 已人工核对且资源仍在曲库中时尊重人工归属；若资源后来被删除，则允许重新参与归属或重新提出核对
  if (alreadyAdded && (status === "resolved" || !part.entry.trackId))
    return { kind: "skip" };
  // 若同投稿前面分 P 扩展了曲目/版本目录（如新建「未归类」或占位版本），需基于最新目录重算候选
  if (catalogExtended && !part.entry.trackId)
    return unmatchedDestination(data, item, part.entry);
  return part.destination;
}

/**
 * 生成来源导入分 P 的规范资源唯一标识
 * @param item 完整 B 站视频元数据
 * @param part 分 P 信息
 * @returns 规范化的资源标识字符串
 */
export function importPartId(item: DetailedVideo, part: BilibiliPart) {
  return resourceIdentity(
    `https://www.bilibili.com/video/${item.bvid}/?p=${part.page || 1}`,
  );
}
