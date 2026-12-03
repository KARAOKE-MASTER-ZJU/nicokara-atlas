import type { LibraryData } from "@/modules/library/model.js";
import type { BilibiliPart, DetailedVideo } from "@atlas/bilibili";
import {
  planSourceImport,
  sourceCandidateQuery,
  sourceImportCandidates,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";

export type ReviewStatus = "pending" | "resolved" | "ignored";

export interface ReviewPart {
  part: BilibiliPart;
  candidateIds?: string[];
  reason?: string;
}

type SourcePart = ReturnType<typeof planSourceImport>[number];

type PartDestination =
  | { kind: "skip" | "unclassified" }
  | { kind: "track"; trackId: string; versionId: string | null }
  | { kind: "review"; entry: ReviewPart };

interface PlannedPart {
  entry: SourcePart;
  id: string;
  destination: PartDestination;
}

/** 无法直接确定歌曲时，用相近歌名生成核对候选。没有候选且无需复核的分 P 归入「未分类」。 */
function unmatchedDestination(
  data: LibraryData,
  item: DetailedVideo,
  entry: SourcePart,
): PartDestination {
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
  // 分词版、MV 合集和联动视频可能包含多首歌，即使没有匹配的歌名也需要人工核对。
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

/** 对视频中符合收录条件的分 P 逐个计算资源标识和初步归属，供后续入库使用。 */
export function planVideoParts(data: LibraryData, item: DetailedVideo) {
  const existing = new Set(
    data.videos.map((video) => resourceIdentity(video.url)),
  );
  const parts = planSourceImport(data.tracks, item, data.versions).map(
    (entry): PlannedPart => {
      const id = importPartId(item, entry.part);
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

/** 结合人工核对状态和本轮已新增的曲目，决定这个分 P 是跳过、挂到歌曲、留在未分类，还是交给人工核对。 */
export function choosePartDestination(
  data: LibraryData,
  item: DetailedVideo,
  part: PlannedPart,
  catalogExtended: boolean,
  status?: ReviewStatus,
): PartDestination {
  if (status && status !== "resolved") return { kind: "skip" };
  const alreadyAdded = data.videos.some(
    (video) => resourceIdentity(video.url) === part.id,
  );
  // 已核对且仍在曲库里的资源保留人工归属。曾经匹配但后来被删除的，可以重新提出候选。
  if (alreadyAdded && (status === "resolved" || !part.entry.trackId))
    return { kind: "skip" };
  // 同一投稿的前几个分 P 可能已创建未分类曲目或演唱版本，后面的分 P 要用更新后的歌名和版本重新找候选。
  if (catalogExtended && !part.entry.trackId)
    return unmatchedDestination(data, item, part.entry);
  return part.destination;
}

export function importPartId(item: DetailedVideo, part: BilibiliPart) {
  return resourceIdentity(
    `https://www.bilibili.com/video/${item.bvid}/?p=${part.page || 1}`,
  );
}
