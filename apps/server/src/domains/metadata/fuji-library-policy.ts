import type { LibraryData } from "../../modules/library/model.js";
import { excludedFujiSongIds } from "./rules/fuji-policy.js";
export function applyFujiLibraryPolicy(library: LibraryData) {
  const excluded = new Set(
    [...excludedFujiSongIds].map((id) => "fujiwarahaji:music:" + id),
  );
  const removedTracks = library.tracks
    .filter((track) => excluded.has(track.id))
    .map((track) => track.id);
  const removedVersions = library.versions
    .filter((version) => removedTracks.includes(version.trackId))
    .map((version) => version.id);
  if (
    library.videos.some((video) =>
      removedVersions.includes(video.songVersionId),
    )
  )
    throw Error(
      "Excluded Fuji song acquired resources; review before deletion",
    );
  library.tracks = library.tracks.filter((track) => !excluded.has(track.id));
  library.versions = library.versions.filter(
    (version) => !removedVersions.includes(version.id),
  );
  for (const track of library.tracks)
    if (track.additionalIds)
      track.additionalIds = track.additionalIds.filter(
        (id) => !excluded.has(id),
      );
  return { removedTracks, removedVersions };
}
