import type { LibraryData } from "../modules/library/model.js";

interface AssociationDecision {
  action: "keep" | "remove";
  videoId: string;
  url: string;
  songVersionId: string;
  trackId: string;
  trackTitle: string;
  sourceTitle: string;
  sourcePartTitle: string;
}

export function applyAssociationReview(
  data: LibraryData,
  review: { groups: { associations: AssociationDecision[] }[] },
) {
  const byId = new Map(data.videos.map((video) => [video.id, video]));
  const versions = new Map(
    data.versions.map((version) => [version.id, version]),
  );
  const tracks = new Map(data.tracks.map((track) => [track.id, track]));
  const remove = new Set<string>();
  const kept = [];
  for (const group of review.groups) {
    for (const expected of group.associations) {
      if (!["keep", "remove"].includes(expected.action))
        throw Error("Unknown review action");
      const video = byId.get(expected.videoId);
      if (!video) {
        if (expected.action === "keep")
          throw Error(
            "Reviewed correct resource was removed: " + expected.videoId,
          );
        continue;
      }
      const version = versions.get(video.songVersionId);
      const track = version && tracks.get(version.trackId);
      if (
        video.url !== expected.url ||
        video.songVersionId !== expected.songVersionId ||
        track?.id !== expected.trackId ||
        track.title !== expected.trackTitle ||
        (video.sourceTitle || video.title) !== expected.sourceTitle ||
        (video.sourcePartTitle || "") !== expected.sourcePartTitle
      )
        throw Error(
          "Reviewed association changed; inspect again: " + expected.videoId,
        );
      if (expected.action === "remove") remove.add(video.id);
      else kept.push(video.id);
    }
  }
  if (kept.some((id) => remove.has(id)))
    throw Error("Conflicting keep/remove decisions");
  return {
    library: {
      ...data,
      videos: data.videos.filter((video) => !remove.has(video.id)),
    },
    report: {
      groups: review.groups.length,
      removed: remove.size,
      kept: kept.length,
      removedIds: [...remove],
      keptIds: kept,
    },
  };
}
