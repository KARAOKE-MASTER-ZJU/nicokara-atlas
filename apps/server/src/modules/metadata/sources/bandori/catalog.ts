import type { SongEvidence, PerformerCredit } from "./providers/evidence.js";
import type {
  MetadataCatalog,
  MetadataTrack,
  MetadataSource,
  MetadataVersion,
  MetadataPerformer,
} from "@/modules/metadata/catalog.js";
import { key } from "@/modules/metadata/identity.js";
import { review } from "@/modules/metadata/catalog.js";

interface Track extends MetadataTrack {
  aliases: string[];
  sources: MetadataSource[];
}
interface Performer extends MetadataPerformer {
  aliases: string[];
  sources: MetadataSource[];
}
interface Version extends MetadataVersion {
  vocalistIds: string[];
  basis: string;
}
export interface BandoriCatalog extends MetadataCatalog {
  tracks: Track[];
  performers: Performer[];
  versions: Version[];
}
export interface SongRecord extends Omit<
  SongEvidence,
  "performers" | "vocalists"
> {
  performerIds: string[];
  vocalistIds?: string[];
}
export function emptyBandoriCatalog(): BandoriCatalog {
  return {
    schemaVersion: 1,
    projects: [
      {
        id: "bang-dream",
        name: "BanG Dream!",
        source: "bestdori",
        sources: ["bestdori", "moenotes"],
        origin: "https://bestdori.com",
        api: "https://bestdori.com/api/",
      },
    ],
    tracks: [],
    performers: [],
    versions: [],
    sources: [],
    reviews: [],
  };
}
const normalized = (value: string) => value.normalize("NFC").trim();
function performerId(catalog: BandoriCatalog, credit: PerformerCredit) {
  const { name, kind, source, aliases = [] } = credit;
  const existing = catalog.performers.find(
    (actor) =>
      actor.kind === kind &&
      (actor.sources.some((ref) => ref.id === source.id) ||
        [actor.name, ...actor.aliases].some(
          (label) => normalized(label) === normalized(name),
        )),
  );
  if (existing) {
    if (!existing.sources.some((ref) => ref.id === source.id))
      existing.sources.push(source);
    return existing.id;
  }
  const id = "bandori:" + kind + ":" + key(normalized(name));
  catalog.performers.push({
    id,
    projectId: "bang-dream",
    name,
    kind,
    aliases,
    source,
    sources: [source],
  });
  return id;
}

export function creditSong(
  catalog: BandoriCatalog,
  song: SongEvidence,
): SongRecord {
  const groups = song.performers.map((person) => performerId(catalog, person));
  const vocalists = song.vocalists?.map((person) =>
    performerId(catalog, person),
  );
  return {
    title: song.title,
    aliases: song.aliases,
    performerIds: groups.length ? groups.sort() : [...(vocalists ?? [])].sort(),
    ...(vocalists && { vocalistIds: vocalists }),
    source: song.source,
    songType: song.songType,
    sourceType: song.sourceType,
    basis: song.basis,
  };
}

function matchingTracks(
  catalog: BandoriCatalog,
  song: SongRecord,
  titles: string[],
) {
  // A shared title is evidence only when the same ordered performing credit identifies the version.
  return catalog.tracks.filter(
    (track) =>
      [track.title, ...track.aliases].some((title) =>
        titles.includes(normalized(title)),
      ) &&
      catalog.versions.some(
        (v) =>
          v.trackId === track.id &&
          v.performerIds.length === song.performerIds.length &&
          v.performerIds.every((id, index) => id === song.performerIds[index]),
      ),
  );
}
function addTrack(catalog: BandoriCatalog, song: SongRecord): Track {
  const track: Track = {
    id: "bandori:music:" + key(song.source.source, song.source.sourceId),
    projectId: "bang-dream",
    subproject: null,
    title: song.title,
    aliases: song.aliases,
    language: null,
    songType: song.songType,
    sourceType: song.sourceType,
    source: song.source,
    sources: [song.source],
  };
  catalog.tracks.push(track);
  for (const existing of catalog.tracks) {
    if (
      existing !== track &&
      normalized(existing.title) === normalized(track.title)
    )
      review(catalog, "same_title_different_credit", {
        trackIds: [existing.id, track.id],
      });
  }
  return track;
}
function reconcileTrack(catalog: BandoriCatalog, song: SongRecord): Track {
  const titles = [song.title, ...song.aliases].map(normalized);
  const matches = matchingTracks(catalog, song, titles);
  if (matches.length > 1)
    review(catalog, "ambiguous_cross_database_match", {
      source: song.source.id,
      trackIds: matches.map((track) => track.id),
    });
  if (matches.length !== 1) return addTrack(catalog, song);
  const track = matches[0];
  track.aliases = [
    ...new Set([
      ...track.aliases,
      ...titles.filter((title) => title !== track.title),
    ]),
  ];
  track.sources.push(song.source);
  if (track.songType && song.songType && track.songType !== song.songType) {
    review(catalog, "song_type_conflict", {
      trackId: track.id,
      source: song.source.id,
      values: [track.songType, song.songType],
    });
    track.songType = null;
    track.typeConflict = true;
  } else if (!track.typeConflict) track.songType ??= song.songType;
  return track;
}
export function mergeRecords(catalog: BandoriCatalog, records: SongRecord[]) {
  for (const song of records) {
    const track = reconcileTrack(catalog, song);
    if (!song.performerIds.length) {
      review(catalog, "missing_actual_performer", {
        trackId: track.id,
        source: song.source.id,
      });
      continue;
    }
    const id = "metadata:" + key(track.id, song.performerIds, []);
    const existing = catalog.versions.find((v) => v.id === id);
    if (existing) {
      existing.sources.push(song.source);
      existing.vocalistIds = [
        ...new Set([...existing.vocalistIds, ...(song.vocalistIds ?? [])]),
      ];
      existing.songType = track.songType;
    } else {
      catalog.versions.push({
        id,
        trackId: track.id,
        projectId: "bang-dream",
        performerIds: song.performerIds,
        vocalistIds: song.vocalistIds ?? [],
        variant: [],
        language: null,
        songType: track.songType,
        sources: [song.source],
        basis: song.basis,
      });
    }
  }
}
