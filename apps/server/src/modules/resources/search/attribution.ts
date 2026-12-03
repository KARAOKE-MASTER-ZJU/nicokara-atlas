import type {
  LibraryData,
  LibraryTrack,
  LibraryVideo,
} from "@/modules/library/model.js";
import { randomUUID } from "node:crypto";
import { validateLibrary } from "@/modules/library/model.js";
import type { BilibiliVideo, DetailedVideo } from "@atlas/bilibili";
import {
  enforceRecordingStatus,
  enforceUploaderTags,
} from "@/modules/library/tags.js";
import {
  planSourceImport,
  prepareAssignedResourceParts,
  tagNewResources,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { ReviewPart } from "@/modules/resources/imports/attribution.js";
import { ensureResourceTags } from "@/modules/resources/imports/parts.js";

// 搜索结果中需要转入人工核对的分 P 项
export interface Attribution {
  item: DetailedVideo;
  entry: ReviewPart;
}

// 单首歌曲搜索返回的候选 B 站视频列表
export type ResourceCandidates = BilibiliVideo[];

/**
 * 将搜索得到的候选视频归属到目标歌曲，生成待入库资源、待人工核对项及归属统计
 * @param library 当前曲库快照
 * @param trackId 目标歌曲 ID
 * @param items 候选视频列表
 * @param options 可选配置，包含已进入核对表的资源标识集合
 * @returns 更新后的曲库副本、新增数量、待核对列表、分类统计及该曲目是否已有资源
 */
export function appendSearchResources(
  library: LibraryData,
  trackId: string,
  items: ResourceCandidates,
  { reviewedIds = new Set<string>() } = {},
) {
  const data = structuredClone(library);
  const track = data.tracks.find((track) => track.id === trackId);
  if (!track) throw Error("歌曲已删除，跳过");
  const versions = new Set(
    data.versions
      .filter((version) => version.trackId === trackId)
      .map((version) => version.id),
  );
  if (!versions.size) throw Error("没有明确原唱，跳过");
  // 收集目标歌曲下已有的资源标识，用于分 P 去重
  const existing = new Set(
    data.videos
      .filter((video) => versions.has(video.songVersionId))
      .map((video) => resourceIdentity(video.url)),
  );
  const reviews: Attribution[] = [];
  const counts = {
    added: 0,
    duplicate: 0,
    noName: 0,
    ambiguous: 0,
    metadataFailure: 0,
    unrelated: 0,
  };
  // 逐个处理候选视频：分 P 元数据不完整的记失败，其余进入归属判定
  for (const item of items) {
    if (item.metadataComplete === false || !item.parts?.length)
      counts.metadataFailure++;
    else
      attributeCandidate(
        data,
        track,
        item as DetailedVideo,
        reviewedIds,
        existing,
        counts,
        reviews,
      );
  }
  // 有新增资源时统一补齐 UP 主标签、收录状态并校验曲库结构
  if (counts.added) {
    enforceUploaderTags(data);
    enforceRecordingStatus(data);
    validateLibrary(data);
  }
  return {
    data,
    added: counts.added,
    reviews,
    counts,
    hasResources: existing.size > 0,
  };
}

// 单首歌曲搜索归属结果的分类计数器
interface AttributionCounts {
  added: number;
  duplicate: number;
  noName: number;
  ambiguous: number;
  metadataFailure: number;
  unrelated: number;
}

/**
 * 将已归属的视频分 P 构造为曲库视频记录
 * @param item 完整 B 站视频元数据
 * @param part 已分配演唱版本的分 P 信息
 * @returns 新建的曲库视频对象
 */
function searchVideo(
  item: DetailedVideo,
  part: ReturnType<typeof prepareAssignedResourceParts>[number],
): LibraryVideo {
  const multi = item.parts.length > 1;
  return {
    id: `video-background-${randomUUID()}`,
    songVersionId: part.versionId!,
    title: item.title + (multi ? ` / ${part.part || "P" + part.page}` : ""),
    sourceTitle: item.title,
    sourcePartTitle: part.part || "",
    sourceTags: part.sourceTags,
    url: part.url,
    platform: "Bilibili",
    duration: part.duration || (multi ? "" : item.duration) || "",
    tagIds: [],
    note: "",
    uploader: item.author || "",
    uploaderId: /^[1-9][0-9]*$/.test(String(item.uploaderId ?? ""))
      ? String(item.uploaderId)
      : null,
    priority: Number(item.videoWeight) || 0,
    weightMetadata: item.weightMetadata,
    available: true,
    reviewEligible: true,
  };
}

/**
 * 对单个候选视频的分 P 执行归属规划，分别收集待核对项、统计跳过原因并追加新增资源
 * @param data 待修改的曲库副本
 * @param track 目标歌曲
 * @param item 候选视频完整元数据
 * @param reviewed 已存在于核对表中的分 P 标识集合
 * @param existing 目标歌曲已有的资源标识集合
 * @param counts 归属结果统计对象
 * @param reviews 待人工核对列表
 */
function attributeCandidate(
  data: LibraryData,
  track: LibraryTrack,
  item: DetailedVideo,
  reviewed: Set<string>,
  existing: Set<string>,
  counts: AttributionCounts,
  reviews: Attribution[],
) {
  // 按曲库歌名与演唱版本规划各分 P 归属，并过滤掉已在核对表中的分 P
  const plan = planSourceImport(data.tracks, item, data.versions).filter(
    (entry) => !reviewed.has(`${item.bvid}#${Number(entry.part.page) || 1}`),
  );
  // 统计歧义候选（送入人工核对）、无匹配歌名及归属到其他歌曲的分 P
  for (const entry of plan) {
    if (entry.status === "review" && entry.candidateIds.includes(track.id)) {
      const id = `${item.bvid}#${Number(entry.part.page) || 1}`;
      if (!data.videos.some((video) => resourceIdentity(video.url) === id)) {
        reviews.push({ item, entry });
        counts.ambiguous++;
      }
    } else if (entry.status === "unmatched") counts.noName++;
    else if (entry.trackId && entry.trackId !== track.id) counts.unrelated++;
  }
  // 提取明确分配给当前歌曲的分 P，去重后构建视频记录并打上推断标签与待审核标签
  const assigned = prepareAssignedResourceParts(track.id, item, plan);
  const added: LibraryVideo[] = [];
  for (const part of assigned) {
    if (existing.has(resourceIdentity(part.url))) counts.duplicate++;
    else added.push(searchVideo(item, part));
  }
  tagNewResources(added, data.videos, [track.title, ...(track.aliases || [])]);
  for (const video of added) {
    video.tagIds.push("pending-review");
    ensureResourceTags(data, video.tagIds);
    existing.add(resourceIdentity(video.url));
  }
  data.videos.push(...added);
  counts.added += added.length;
}
