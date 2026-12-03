import type {
  MetadataCatalog,
  MetadataTrack,
} from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";

export function originalCatalog(catalog: MetadataCatalog) {
  const tracks = catalog.tracks.filter(
    (t) => t.songType === "original" && !t.typeConflict,
  );
  const trackIds = new Set(tracks.map((t) => t.id));
  const versions = catalog.versions.filter(
    (v) => trackIds.has(v.trackId) && v.songType === "original",
  );
  const actorIds = new Set(
    versions.flatMap((v) => [...v.performerIds, ...(v.vocalistIds || [])]),
  );
  return {
    ...catalog,
    tracks,
    versions,
    performers: catalog.performers.filter((p) => actorIds.has(p.id)),
    reviews: catalog.reviews.filter(
      (r) =>
        trackIds.has(r.evidence?.trackId as string) ||
        (r.evidence?.trackIds as string[] | undefined)?.some((id) =>
          trackIds.has(id),
        ),
    ),
  };
}

// Preserve published IDs even if a second source later supplies the canonical title.
export function reconcileIds(
  incoming: MetadataCatalog,
  previous: MetadataCatalog,
  { allowScopeChange = false } = {},
) {
  const result = structuredClone(incoming);
  const mapping = new Map<string, string>();
  const occupied = new Set<string>();
  for (const track of result.tracks) {
    const ids = new Set((track.sources || [track.source]).map((s) => s.id));
    const matches = previous.tracks.filter((t) =>
      (t.sources || [t.source]).some((s) => ids.has(s.id)),
    );
    if (matches.length > 1 && !allowScopeChange)
      throw new Error(`Ambiguous prior source mapping: ${track.id}`);
    let stable =
      matches.find((t) => t.id === track.id)?.id || matches[0]?.id || track.id;
    if (occupied.has(stable)) {
      if (!allowScopeChange)
        throw new Error(`Source split requires review: ${stable}`);
      stable = track.id;
    }
    if (occupied.has(stable))
      throw new Error(`Duplicate incoming ID: ${stable}`);
    occupied.add(stable);
    mapping.set(track.id, stable);
    track.id = stable;
  }
  for (const v of result.versions) {
    v.trackId = mapping.get(v.trackId)!;
    const prior = previous.versions.find(
      (p) =>
        p.trackId === v.trackId &&
        JSON.stringify(p.performerIds) === JSON.stringify(v.performerIds) &&
        JSON.stringify(p.variant) === JSON.stringify(v.variant),
    );
    v.id = prior?.id || `metadata:${key(v.trackId, v.performerIds, v.variant)}`;
  }
  for (const r of result.reviews) {
    if (r.evidence?.trackId)
      r.evidence.trackId =
        mapping.get(r.evidence.trackId as string) || r.evidence.trackId;
    if (r.evidence?.trackIds)
      r.evidence.trackIds = (r.evidence.trackIds as string[]).map(
        (id) => mapping.get(id) || id,
      );
  }
  return result;
}

function fingerprint(catalog: MetadataCatalog, track: MetadataTrack) {
  return JSON.stringify({
    title: track.title,
    aliases: [...(track.aliases || [])].sort(),
    songType: track.songType,
    sources: (track.sources || [track.source]).map((s) => s.id).sort(),
    versions: catalog.versions
      .filter((v) => v.trackId === track.id)
      .map((v) => ({
        id: v.id,
        performerIds: v.performerIds,
        vocalistIds: [...(v.vocalistIds || [])].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
}
export function originalDelta(
  previous: MetadataCatalog,
  incoming: MetadataCatalog,
) {
  const before = new Map(previous.tracks.map((t) => [t.id, t]));
  const after = new Map(incoming.tracks.map((t) => [t.id, t]));
  return {
    added: incoming.tracks.filter((t) => !before.has(t.id)).map((t) => t.id),
    changed: incoming.tracks
      .filter(
        (t) =>
          before.has(t.id) &&
          fingerprint(previous, before.get(t.id)!) !== fingerprint(incoming, t),
      )
      .map((t) => t.id),
    noLongerConfirmed: previous.tracks
      .filter((t) => !after.has(t.id))
      .map((t) => t.id),
  };
}
