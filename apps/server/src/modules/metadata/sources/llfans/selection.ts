import type { ArtistDictionary, SourceSong } from "./graphql.js";
import { ENDPOINT } from "./graphql.js";
import {
  describeSongs,
  splitLlFansSingers,
  llFansSingerKey,
} from "./credits.js";
import type { CleanVersion, Review } from "./credits.js";
import { excludedLlSongs } from "@/modules/metadata/reconcile/llfans-fuji.js";
import type {
  MetadataCatalog,
  MetadataPerformer,
  MetadataTrack,
  MetadataVersion,
  MetadataSource,
} from "@/modules/metadata/catalog.js";

type Catalog = Omit<MetadataCatalog, "tracks" | "versions" | "performers"> & {
  tracks: (MetadataTrack & { llfans: CleanVersion })[];
  versions: (MetadataVersion & {
    llfans: CleanVersion;
    vocalistIds: string[];
  })[];
  performers: (MetadataPerformer & { creditFrom?: string })[];
};
type SelectionMode = "verified-original" | "selected-by-id";
function source(id: string, url: string, collectedAt: string): MetadataSource {
  return {
    id: `llfans:${id}`,
    source: "llfans",
    sourceId: id,
    url,
    collectedAt,
  };
}

function addPerformer(
  catalog: Catalog,
  seen: Set<string>,
  performer: MetadataPerformer,
) {
  if (seen.has(performer.id)) return;
  seen.add(performer.id);
  catalog.performers.push(performer);
}

function appendCredits(
  catalog: Catalog,
  seen: Set<string>,
  record: CleanVersion,
  songSource: MetadataSource,
  collectedAt: string,
) {
  const performer = record.performer!;
  const performerId = "llfans:artist-variant:" + performer.variant_id;
  addPerformer(catalog, seen, {
    id: performerId,
    projectId: "love-live",
    name: performer.name,
    kind: record.actual_members.length === 1 ? "person" : "group",
    source: source(
      "artist-variant:" + performer.variant_id,
      "https://ll-fans.jp/data/artist/" + performer.artist_id,
      collectedAt,
    ),
  });
  const vocalistIds = record.actual_members.map((member) => {
    const id = "llfans:character:" + member.character_id;
    addPerformer(catalog, seen, {
      id,
      projectId: "love-live",
      name: member.name!,
      kind: "person",
      source: songSource,
    });
    return id;
  });
  return { performerId, vocalistIds };
}

function appendVersion(
  catalog: Catalog,
  seen: Set<string>,
  record: CleanVersion,
  mode: SelectionMode,
  collectedAt: string,
) {
  const songSource = source(
    "song:" + record.song_id,
    record.source_url,
    collectedAt,
  );
  const trackId = "llfans:track:" + record.song_id;
  const songType = mode === "verified-original" ? "original" : null;
  catalog.tracks.push({
    id: trackId,
    projectId: "love-live",
    subproject: record.series.map((s) => s.id).join(","),
    title: record.title,
    aliases: null,
    language: null,
    songType,
    sourceType:
      mode === "verified-original"
        ? "verified original"
        : "user_requested_smallest_version_id",
    source: songSource,
    llfans: record,
  });
  const { performerId, vocalistIds } = appendCredits(
    catalog,
    seen,
    record,
    songSource,
    collectedAt,
  );
  catalog.versions.push({
    id: `llfans:version:${record.version_id}`,
    trackId,
    projectId: "love-live",
    performerIds: [performerId],
    vocalistIds: [...new Set(vocalistIds)],
    variant: [record.display_name],
    language: null,
    songType,
    sources: [
      source(`version:${record.version_id}`, record.source_url, collectedAt),
    ],
    llfans: record,
  });
}

export function toCatalog(
  records: CleanVersion[],
  reviews: Review[],
  collectedAt: string,
  mode: SelectionMode = "verified-original",
): Catalog {
  const catalog: Catalog = {
    schemaVersion: 1,
    projects: [
      {
        id: "love-live",
        name: "Love Live!",
        source: "llfans",
        origin: "https://ll-fans.jp",
        api: ENDPOINT,
      },
    ],
    tracks: [],
    versions: [],
    performers: [],
    sources: [],
    reviews: reviews.map((r) => ({
      id: `llfans:review:${r.song_id}`,
      status: "pending",
      reason: r.reasons.join(","),
      evidence: r,
    })),
  };
  const seen = new Set<string>();
  for (const record of records)
    appendVersion(catalog, seen, record, mode, collectedAt);
  if (mode === "selected-by-id") splitEnsembleCredits(catalog);
  return catalog;
}

function splitEnsembleCredits(catalog: Catalog) {
  const performers = new Map(catalog.performers.map((p) => [p.id, p]));
  for (const v of catalog.versions) {
    v.performerIds = v.performerIds.flatMap((id) => {
      const raw = performers.get(id)!;
      const names = splitLlFansSingers(raw.name);
      if (names.length === 1) return [id];
      return names.map((name) => {
        const id = `llfans:credit:${llFansSingerKey(name)}`;
        if (!performers.has(id))
          performers.set(id, {
            ...raw,
            id,
            name,
            kind: null,
            creditFrom: raw.id,
          });
        return id;
      });
    });
  }
  const used = new Set(
    catalog.versions.flatMap((v) => [...v.performerIds, ...v.vocalistIds]),
  );
  catalog.performers = [...performers.values()].filter((p) => used.has(p.id));
}

type NamedVersion = CleanVersion & {
  performer: NonNullable<CleanVersion["performer"]>;
};

function hasNamedVocals(version: CleanVersion): version is NamedVersion {
  return !version.instrumental && Boolean(version.performer?.name);
}

/** 在有演唱者署名的非伴奏版本中，按数值取最小的来源版本 ID。找不到合格版本就返回空。 */
function smallestNamedVocal(
  versions: CleanVersion[],
): NamedVersion | undefined {
  let first: NamedVersion | undefined;
  for (const version of versions) {
    if (
      hasNamedVocals(version) &&
      (!first || BigInt(version.version_id) < BigInt(first.version_id))
    )
      first = version;
  }
  return first;
}

/** 为每首纳入范围的 LL 歌曲选一个署名版本，缺少合格版本的留待核对。最小 ID 是本库的选版约定，来源是否为翻唱仍需另行确认。 */
export function selectLlFans(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  collectedAt: string,
) {
  const { candidates, missing } = describeSongs(songs, dictionary);
  const selected = [];
  const reviews = [];
  for (const song of candidates.sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  )) {
    if (excludedLlSongs.has(String(song.song_id))) continue;
    const version = smallestNamedVocal(song.versions);
    if (!version) {
      reviews.push({
        song_id: song.song_id,
        title: song.title,
        reasons: ["no_named_vocal_version"],
      });
      continue;
    }
    selected.push({
      ...version,
      selection_basis: {
        rule: "user_requested_smallest_version_id",
        description:
          "按用户指定，选具名非伴奏原唱中最小版本ID对应的演唱者作为原唱；未核验cover",
      },
    });
  }
  const catalog = toCatalog(selected, reviews, collectedAt, "selected-by-id");
  return {
    selected,
    catalog,
    reviews,
    missing,
    excluded: candidates
      .filter((song) => excludedLlSongs.has(String(song.song_id)))
      .map((song) => ({
        song_id: song.song_id,
        title: song.title,
        reason: excludedLlSongs.get(String(song.song_id)),
      })),
  };
}
