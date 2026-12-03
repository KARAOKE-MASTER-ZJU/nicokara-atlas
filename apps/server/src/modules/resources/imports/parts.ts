import type {
  LibraryData,
  LibraryVersion,
  LibraryVideo,
} from "@/modules/library/model.js";
import { randomUUID } from "node:crypto";
import type { BilibiliPart, BilibiliVideo } from "@atlas/bilibili";
import {
  tagNewResources,
  videoSourceTags,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";

function duration(value: unknown) {
  if (typeof value === "string" && value.includes(":")) return value;
  const n = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const seconds = String(n % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

export function unclassifiedTrack(data: LibraryData) {
  let track =
    data.tracks.find((t) => t.id === "unclassified-resources") ||
    data.tracks.find((t) => t.title === "未归类");
  if (!track) {
    track = {
      id: "unclassified-resources",
      title: "未归类",
      aliases: [],
      tagIds: [],
      note: "",
    };
    data.tracks.push(track);
  }
  return track;
}

export function appendImportPart(
  data: LibraryData,
  item: BilibiliVideo,
  part: BilibiliPart,
  trackId: string,
  versionId?: string | null,
  { manual = false } = {},
) {
  const track = data.tracks.find((track) => track.id === trackId);
  if (!track)
    throw Object.assign(Error("目标歌曲已删除，请重新核对"), { status: 409 });
  const versions = data.versions.filter(
    (version) => version.trackId === trackId,
  );
  const versionIds = new Set(versions.map((version) => version.id));
  const url = `https://www.bilibili.com/video/${item.bvid}/?p=${Number(part.page) || 1}`;
  const identity = resourceIdentity(url);
  if (
    data.videos.some(
      (video) =>
        versionIds.has(video.songVersionId) &&
        resourceIdentity(video.url) === identity,
    )
  )
    return 0;
  const version = ensureImportVersion(data, versions, trackId, versionId);
  const video = importedVideo(item, part, version.id, url);
  const titles = [track.title, ...(track.aliases || [])];
  if (manual) {
    video.tagIds = inferVideoTags(item.title, part.part || "", url, titles);
    if (!video.tagIds.length) video.tagIds.push("vocal-unmarked");
  } else {
    tagNewResources([video], data.videos, titles);
    video.tagIds.push("pending-review");
  }
  ensureResourceTags(data, video.tagIds);
  data.videos.push(video);
  return 1;
}

function ensureImportVersion(
  data: LibraryData,
  versions: LibraryVersion[],
  trackId: string,
  versionId?: string | null,
) {
  let version: LibraryVersion | undefined;
  if (versionId) {
    version = versions.find((candidate) => candidate.id === versionId);
    if (!version)
      throw Object.assign(Error("原唱已变化，请重新核对"), { status: 409 });
  } else {
    version =
      versions.length === 1
        ? versions[0]
        : versions.find(
            (candidate) => candidate.displayName === "待确认演唱者",
          );
  }
  if (version) return version;
  const placeholder = {
    id: "version-background-" + randomUUID(),
    trackId,
    displayName: "待确认演唱者",
    tagIds: [],
    note: "",
  };
  data.versions.push(placeholder);
  return placeholder;
}

const resourceTagNames: Record<string, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  "vocal-unmarked": "未标注Vocal",
  "pending-review": "待审核",
  "custom-time-anomaly": "时间异常",
};

export function ensureResourceTags(data: LibraryData, ids: string[]) {
  for (const id of ids)
    if (!data.tags.some((tag) => tag.id === id))
      data.tags.push({ id, name: resourceTagNames[id] || id, scope: "video" });
}

function importedVideo(
  item: BilibiliVideo,
  part: BilibiliPart,
  versionId: string,
  url: string,
): LibraryVideo {
  return {
    id: "video-background-" + randomUUID(),
    songVersionId: versionId,
    title:
      item.title +
      ((item.parts?.length ?? 0) > 1
        ? ` / ${part.part || "P" + part.page}`
        : ""),
    sourceTitle: item.title,
    sourcePartTitle: part.part || "",
    sourceTags: videoSourceTags(item),
    url,
    platform: "Bilibili",
    duration: duration(part.duration),
    uploader: item.author || "",
    uploaderId: /^[1-9]\d*$/.test(String(item.uploaderId || ""))
      ? String(item.uploaderId)
      : null,
    priority: Number(item.videoWeight) || 0,
    weightMetadata: item.weightMetadata,
    available: true,
    reviewEligible: true,
    tagIds: [],
    note: "",
  };
}
