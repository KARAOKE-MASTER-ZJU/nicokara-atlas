import type { LibraryData } from "@/modules/library/model.js";
import {
  append as appendImportedTrack,
  sourceTrack as findSourceTrack,
} from "@atlas/shared/rules/import-review";
import { key } from "@/modules/metadata/identity.js";
import {
  review,
  validateCatalog,
  type MetadataCatalog,
  type MetadataReview,
} from "@/modules/metadata/catalog.js";
import { splitBandoriPerformerCredits } from "@/modules/metadata/sources/bandori/performers.js";
// Conservative preview adapter for existing Track/SongVersion/Tag UI data. It only appends;
// existing title matches are queued for review rather than modifying manual records.
export function previewLibrary(catalog: MetadataCatalog, library: LibraryData) {
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const result = structuredClone(library);
  const reviews = { reviews: [] as MetadataReview[] };
  const trackIds = new Map<string, string>();
  for (const track of catalog.tracks) {
    const target =
      findSourceTrack(result, track.id) ||
      appendImportedTrack(result, {
        id: track.id,
        title: track.title,
        aliases: track.aliases || [],
        note: "",
        tagIds: [],
      });
    trackIds.set(track.id, target.id);
    if (target.importReview?.status === "pending")
      review(reviews, "existing_library_title_match", {
        trackId: track.id,
        title: track.title,
        candidateIds: target.importReview.candidateIds,
      });
  }
  const usedCredits = new Set(
    catalog.versions.flatMap((v) => [
      ...v.performerIds,
      ...(v.vocalistIds || []),
    ]),
  );
  for (const performer of catalog.performers.filter((p) =>
    usedCredits.has(p.id),
  )) {
    const id = `performer-metadata:${key(performer.id)}`;
    if (!result.tags.some((t) => t.id === id))
      result.tags.push({
        id,
        name: performer.name,
        aliases: [],
        category: "performer",
        scope: "songVersion",
        status: "active",
      });
  }
  for (const version of catalog.versions) {
    if (
      !trackIds.has(version.trackId) ||
      result.versions.some((v) => v.id === version.id)
    )
      continue;
    const creditIds = [
      ...new Set([...version.performerIds, ...(version.vocalistIds || [])]),
    ];
    result.versions.push({
      id: version.id,
      trackId: trackIds.get(version.trackId)!,
      displayName: creditIds
        .map((id) => catalog.performers.find((p) => p.id === id)!.name)
        .join(" × "),
      note: "",
      tagIds: creditIds.map((id) => `performer-metadata:${key(id)}`),
    });
  }
  return { library: result, reviews: reviews.reviews };
}
