import type { LibraryData } from "../../modules/library/model.js";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
export function relabelVocals(
  library: LibraryData,
  reference: Record<string, string>,
) {
  const data = structuredClone(library),
    changes = [],
    conflicts = [];
  const tracks = new Map(data.tracks.map((t) => [t.id, t]));
  const versions = new Map(data.versions.map((v) => [v.id, v]));
  const marker = "custom-vocal-conflict-temp";
  for (const video of data.videos) {
    const version = versions.get(video.songVersionId);
    const track = version && tracks.get(version.trackId);
    const split = video.title.lastIndexOf(" / ");
    const title =
      video.sourceTitle ??
      (split < 0 ? video.title : video.title.slice(0, split));
    const part =
      video.sourcePartTitle ?? (split < 0 ? "" : video.title.slice(split + 3));
    const before = video.tagIds.filter((t) => t === "on" || t === "off");
    const inferred = inferVideoTags(
      title,
      part,
      video.url,
      track ? [track.title, ...(track.aliases || [])] : [],
    );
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
    const current = video.tagIds.filter((t) => t === "on" || t === "off"),
      backup = reference[resourceIdentity(video.url)];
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
