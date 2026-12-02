import type {
  LibraryData,
  LibraryTag,
  LibraryVideo,
} from "../library/model.js";

export const unavailableTag = "resource-unavailable";
export const vocalTagIds = [
  "on",
  "off",
  "vocal-unmarked",
  "vocal-pending-confirmation",
];
export function resourceUnavailable(video: LibraryVideo) {
  return (
    video.available === false ||
    video.resourceCheck?.status === "unavailable" ||
    (video.tagIds || []).includes(unavailableTag)
  );
}
export function resourceCheckEligible(
  video: LibraryVideo | undefined,
): video is LibraryVideo {
  return (
    !!video &&
    (!resourceUnavailable(video) ||
      video.resourceCheck?.reasonCode === "owner_only")
  );
}
export function enforceResourceStatus(
  data: LibraryData,
  detectedAt = new Date().toISOString(),
) {
  let count = 0;
  for (const video of data.videos) {
    if (!resourceUnavailable(video)) continue;
    count++;
    video.available = false;
    video.tagIds = [
      ...new Set([
        ...(video.tagIds || []).filter((id) => !vocalTagIds.includes(id)),
        unavailableTag,
      ]),
    ];
    video.resourceCheck = {
      ...video.resourceCheck,
      status: "unavailable",
      unavailableAt:
        video.resourceCheck?.unavailableAt ||
        video.resourceCheck?.checkedAt ||
        detectedAt,
    };
  }
  if (count) {
    let tag = data.tags.find((item) => item.id === unavailableTag);
    if (!tag) {
      tag = { id: unavailableTag } as LibraryTag;
      data.tags.push(tag);
    }
    Object.assign(tag, {
      name: "资源不可用",
      scope: "video",
      category: "资源状态",
    });
  }
  return count;
}
