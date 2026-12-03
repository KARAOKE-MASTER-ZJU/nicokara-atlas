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

export interface Attribution {
  item: DetailedVideo;
  entry: ReviewPart;
}

export type ResourceCandidates = BilibiliVideo[];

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

interface AttributionCounts {
  added: number;
  duplicate: number;
  noName: number;
  ambiguous: number;
  metadataFailure: number;
  unrelated: number;
}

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

function attributeCandidate(
  data: LibraryData,
  track: LibraryTrack,
  item: DetailedVideo,
  reviewed: Set<string>,
  existing: Set<string>,
  counts: AttributionCounts,
  reviews: Attribution[],
) {
  const plan = planSourceImport(data.tracks, item, data.versions).filter(
    (entry) => !reviewed.has(`${item.bvid}#${Number(entry.part.page) || 1}`),
  );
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
