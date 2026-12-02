import { removeTracksWithoutVideos } from "../../modules/metadata/reconcile/merge.js";
import type { LibraryData } from "../../modules/library/model.js";
import { excludedFujiSongIds } from "./rules/fuji-policy.js";
export function applyFujiLibraryPolicy(library: LibraryData) {
  const excluded = new Set(
    [...excludedFujiSongIds].map((id) => "fujiwarahaji:music:" + id),
  );
  const {
    library: remaining,
    removedTracks,
    removedVersions,
  } = removeTracksWithoutVideos(
    library,
    excluded,
    "Excluded Fuji song acquired resources; review before deletion",
  );
  library.tracks = remaining.tracks;
  library.versions = remaining.versions;
  for (const track of library.tracks)
    if (track.additionalIds)
      track.additionalIds = track.additionalIds.filter(
        (id) => !excluded.has(id),
      );
  return { removedTracks, removedVersions };
}
