// B 站搜索结果（「为这首歌找资源」）里的合集：判断它的哪些分 P 是这首歌（packages/bilibili 的搜索用）
import type {
  SourceVideo,
  TrackIdentity,
  VersionIdentity,
  VideoTag,
} from "./resource-attribution.js";
import { planResourceAttribution } from "./resource-attribution.js";

function videoSourceTags(item: SourceVideo) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value)
    ? (value as (VideoTag | string)[])
        .map((tag) =>
          typeof tag === "string" ? tag : tag.tag_name || tag.name || "",
        )
        .filter(Boolean)
    : String(value)
        .split(/[,，;]/u)
        .filter(Boolean);
}

export function planSourceImport(
  tracks: readonly TrackIdentity[],
  item: SourceVideo,
  versions: readonly VersionIdentity[] = [],
) {
  return planResourceAttribution(
    tracks,
    { ...item, tags: videoSourceTags(item) },
    versions,
  );
}
