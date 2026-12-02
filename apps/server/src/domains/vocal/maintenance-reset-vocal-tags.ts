import type { LibraryData } from "../../modules/library/model.js";
import {
  inferVideoTags,
  inferSiblingVocalTags,
} from "@atlas/shared/rules/tag-rules";
export function resetVocalTags(library: LibraryData) {
  const data = structuredClone(library);
  const tracks = new Map(data.tracks.map((t) => [t.id, t]));
  const versions = new Map(data.versions.map((v) => [v.id, v]));
  const removed = new Set([
    "on",
    "off",
    "vocal-unmarked",
    "custom-vocal-conflict-temp",
  ]);
  for (const video of data.videos) {
    const split = video.title.lastIndexOf(" / ");
    const title =
      video.sourceTitle ??
      (split < 0 ? video.title : video.title.slice(0, split));
    const part =
      video.sourcePartTitle ?? (split < 0 ? "" : video.title.slice(split + 3));
    const version = versions.get(video.songVersionId);
    const track = version && tracks.get(version.trackId);
    video.tagIds = [
      ...video.tagIds.filter((id) => !removed.has(id)),
      ...inferVideoTags(
        title,
        part,
        video.url,
        track ? [track.title, ...(track.aliases || [])] : [],
      ),
    ];
  }
  inferSiblingVocalTags(data.videos);
  for (const video of data.videos)
    if (!video.tagIds.some((id) => id === "on" || id === "off"))
      video.tagIds.push("vocal-unmarked");
  data.tags = data.tags.filter((t) => t.id !== "custom-vocal-conflict-temp");
  for (const [id, name] of [
    ["on", "On Vocal"],
    ["off", "Off Vocal"],
    ["vocal-unmarked", "未标注Vocal"],
  ])
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({ id, name, scope: "video" });
  return data;
}
