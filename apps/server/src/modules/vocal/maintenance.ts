import {
  inferVideoTags,
  inferSiblingVocalTags,
} from "@atlas/shared/rules/tag-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { LibraryData, LibraryVideo } from "@/modules/library/model.js";

function titleEvidence(library: LibraryData) {
  const tracks = new Map(library.tracks.map((track) => [track.id, track]));
  const versions = new Map(
    library.versions.map((version) => [version.id, version]),
  );
  return (video: LibraryVideo) => {
    const version = versions.get(video.songVersionId);
    const track = version && tracks.get(version.trackId);
    // Older resources stored the video and part titles together.
    const split = video.title.lastIndexOf(" / ");
    const title =
      video.sourceTitle ??
      (split < 0 ? video.title : video.title.slice(0, split));
    const part =
      video.sourcePartTitle ?? (split < 0 ? "" : video.title.slice(split + 3));
    const names = track ? [track.title, ...(track.aliases || [])] : [];
    return {
      track,
      part,
      inferred: inferVideoTags(title, part, video.url, names),
    };
  };
}

export function relabelVocals(
  library: LibraryData,
  reference: Record<string, string>,
) {
  const data = structuredClone(library);
  const changes = [];
  const conflicts = [];
  const evidenceFor = titleEvidence(data);
  const marker = "custom-vocal-conflict-temp";
  for (const video of data.videos) {
    const { track, part, inferred } = evidenceFor(video);
    const before = video.tagIds.filter((t) => t === "on" || t === "off");
    video.tagIds = video.tagIds.filter((t) => t !== marker);
    if (inferred.length === 1) {
      video.tagIds = video.tagIds.filter((t) => t !== "on" && t !== "off");
      video.tagIds.push(inferred[0]);
      if (JSON.stringify(before) !== JSON.stringify(inferred))
        changes.push({
          id: video.id,
          title: video.title,
          url: video.url,
          before,
          after: inferred,
        });
    }
    const current = video.tagIds.filter((t) => t === "on" || t === "off");
    const backup = reference[resourceIdentity(video.url)];
    if (
      backup &&
      current.length &&
      !(current.length === 1 && current[0] === backup)
    ) {
      video.tagIds.push(marker);
      conflicts.push({
        id: video.id,
        song: track?.title || "",
        title: video.title,
        part,
        url: video.url,
        current,
        backup,
      });
    }
  }
  for (const id of ["on", "off"])
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name: id === "on" ? "On Vocal" : "Off Vocal",
        scope: "video",
      });
  data.tags = data.tags.filter((t) => t.id !== marker);
  if (conflicts.length)
    data.tags.push({
      id: marker,
      name: "人声标签冲突（临时）",
      scope: "video",
    });
  return { data, changes, conflicts };
}

export function resetVocalTags(library: LibraryData) {
  const data = structuredClone(library);
  const evidenceFor = titleEvidence(data);
  const removed = new Set([
    "on",
    "off",
    "vocal-unmarked",
    "custom-vocal-conflict-temp",
  ]);
  for (const video of data.videos) {
    const { inferred } = evidenceFor(video);
    video.tagIds = [
      ...video.tagIds.filter((id) => !removed.has(id)),
      ...inferred,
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
