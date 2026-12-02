import type {
  ArtistDictionary,
  CoverEvidence,
  DownloadReport,
  SourceSong,
} from "./llfans/types.js";
import type {
  MetadataCatalog,
  MetadataPerformer,
  MetadataTrack,
  MetadataVersion,
  MetadataSource,
} from "../domains/metadata/catalog.js";

type Review = {
  song_id: string;
  title: string;
  reasons: string[];
  version_ids?: string[];
  source_url?: string;
};
import { readFile, writeFile } from "node:fs/promises";
import { validateCatalog } from "../domains/metadata/metadata.js";
import { ENDPOINT } from "./llfans/endpoint.js";
const root = "outputs/llfans";
export function cleanSongs(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  evidence: CoverEvidence = {},
) {
  const artists = new Map(
    dictionary.artistVariants.map((a) => [String(a.id), a]),
  );
  const series = new Map(
    dictionary.seriesList.map((s) => [String(s.id), s.name]),
  );
  const records = [],
    reviews: Review[] = [],
    excluded = [],
    merged = [],
    candidates = [];
  const missing = {
    coverStatus: 0,
    versionArtist: 0,
    actualMembers: 0,
    memberName: 0,
    cv: 0,
    releaseDate: 0,
    versionName: 0,
  };
  for (const song of songs) {
    const versions = song.songVersions.map((v) => {
      const a = artists.get(String(v.artistVariantId)),
        set = a?.artistConfigurationCastSet,
        config = set?.artistConfiguration;
      const characters = new Map(
        (config?.characters || []).map((c) => [String(c.id), c]),
      );
      const members = (set?.characterCasts || []).map((cc) => ({
        character_id: String(cc.characterId),
        member_id: characters.get(String(cc.characterId))?.member?.id ?? null,
        name: characters.get(String(cc.characterId))?.fullName ?? null,
        character_cast_id: String(cc.id),
        credit_title: cc.title,
        cv: cc.cast ? { id: String(cc.cast.id), name: cc.cast.fullName } : null,
      }));
      const reasons = [];
      // Only a version's exact cast-set is counted. Configuration characters only supply names.
      if (v.artistVariantId && !a) reasons.push("unresolved_artist_variant");
      if (!members.length) reasons.push("actual_members_unconfirmed");
      if (members.some((m) => !m.name)) reasons.push("member_name_missing");
      if (members.some((m) => !m.cv?.name)) reasons.push("cv_missing");
      if (new Set(members.map((m) => m.character_id)).size !== members.length)
        reasons.push("multiple_casts_for_character");
      if (config?.supportingCasts?.length)
        reasons.push("supporting_cast_vocal_participation_unconfirmed");
      const releases = v.discTracks.map((d) => ({
        disc_track_id: d.id,
        disc_id: d.disc.id,
        discography_version_id: d.disc.discographyVersion.id,
        edition_name: d.disc.discographyVersion.name,
        discography_id: d.disc.discographyVersion.discography.id,
        name: d.disc.discographyVersion.discography.name,
        released_at: d.disc.discographyVersion.discography.releasedAt,
      }));
      const released =
        releases
          .map((r) => r.released_at)
          .filter((r) => r && Number.isFinite(Date.parse(r)))
          .sort()[0] ?? null;
      const entry = evidence[String(song.id)]?.versions?.[String(v.id)];
      const coverStatus =
        entry?.source_url && ["original", "cover"].includes(entry.status)
          ? entry.status
          : "unknown";
      // An explicit Off Vocal subtitle is an instrumental exclusion, never a cover decision.
      const instrumental =
        v.artistVariantId === null &&
        /off\s*vocal|instrumental|カラオケ/i.test(v.subtitleString || "");
      if (coverStatus === "unknown" && !instrumental) missing.coverStatus++;
      if (v.artistVariantId && !a) missing.versionArtist++;
      if (!members.length && !instrumental) missing.actualMembers++;
      missing.memberName += members.filter((m) => !m.name).length;
      missing.cv += members.filter((m) => !m.cv?.name).length;
      if (!released) missing.releaseDate++;
      if (v.name === null) missing.versionName++;
      return {
        song_id: String(song.id),
        title: song.name,
        version_id: String(v.id),
        version_name: v.name,
        subtitle: v.subtitleString,
        display_name: (v.name ?? song.name) + (v.subtitleString ?? ""),
        source_is_original: v.isOriginal,
        cover_status: coverStatus,
        cover_evidence: coverStatus === "unknown" ? null : entry,
        performer: a
          ? {
              variant_id: String(a.id),
              name: a.displayName,
              artist_id: config?.artist.id,
              artist_name: config?.artist.name,
              configuration_id: config?.id,
              configuration_name: config?.name,
              configuration_note: config?.note,
              cast_set_id: a.artistConfigurationCastSet.id,
              cast_set_name: a.artistConfigurationCastSet.name,
              cast_set_note: a.artistConfigurationCastSet.note,
            }
          : null,
        actual_members: members,
        actual_singer_count: reasons.length
          ? null
          : new Set(members.map((m) => m.cv!.id)).size,
        series: song.seriesIds.map((id) => ({
          id: String(id),
          name: series.get(String(id)) ?? null,
        })),
        released_on: released,
        song_released_on: song.releasedOn,
        releases,
        source_url: `https://ll-fans.jp/data/song/${song.id}`,
        instrumental,
        review_reasons: reasons,
      };
    });
    candidates.push({ song_id: String(song.id), title: song.name, versions });
    for (const v of versions)
      if (v.cover_status === "cover" || v.instrumental)
        excluded.push({
          song_id: v.song_id,
          version_id: v.version_id,
          reason: v.instrumental ? "instrumental" : "cover",
          evidence: v.cover_evidence,
        });
    const vocal = versions.filter(
      (v) => !v.instrumental && v.cover_status !== "cover",
    );
    const reasons = [
      ...new Set(
        vocal.flatMap((v) => [
          ...(v.cover_status === "unknown" ? ["cover_status_unconfirmed"] : []),
          ...v.review_reasons,
          ...(!v.released_on ? ["release_date_unconfirmed"] : []),
        ]),
      ),
    ];
    if (reasons.length) {
      reviews.push({
        song_id: String(song.id),
        title: song.name,
        reasons,
        version_ids: vocal.map((v) => v.version_id),
        source_url: `https://ll-fans.jp/data/song/${song.id}`,
      });
      continue;
    }
    vocal.sort(
      (a, b) =>
        Number(b.actual_singer_count) - Number(a.actual_singer_count) ||
        Number(b.source_is_original) - Number(a.source_is_original) ||
        (a.released_on ?? "9999").localeCompare(b.released_on ?? "9999"),
    );
    if (!vocal.length) continue;
    const selected = vocal[0];
    if (
      vocal[1] &&
      selected.actual_singer_count === vocal[1].actual_singer_count &&
      selected.source_is_original === vocal[1].source_is_original &&
      selected.released_on === vocal[1].released_on
    ) {
      reviews.push({
        song_id: String(song.id),
        title: song.name,
        reasons: ["equally_ranked_versions"],
        version_ids: vocal.map((v) => v.version_id),
      });
      continue;
    }
    records.push({
      ...selected,
      selection_basis: {
        grouping:
          "explicit Song.songVersions relationship; never title matching",
        member_count:
          "distinct named cast IDs in exact version artistVariant cast-set",
        ranking: [
          "largest actual singer count",
          "source original release flag",
          "earliest disc release date",
        ],
        discarded_version_ids: vocal.slice(1).map((v) => v.version_id),
      },
    });
    merged.push(
      ...vocal.slice(1).map((v) => ({
        song_id: v.song_id,
        discarded_version_id: v.version_id,
        selected_version_id: selected.version_id,
      })),
    );
  }
  return { records, reviews, excluded, merged, candidates, missing };
}
export type CleanVersion = ReturnType<
  typeof cleanSongs
>["candidates"][number]["versions"][number];
type Catalog = Omit<MetadataCatalog, "tracks" | "versions" | "performers"> & {
  tracks: (MetadataTrack & { llfans: CleanVersion })[];
  versions: (MetadataVersion & {
    llfans: CleanVersion;
    vocalistIds: string[];
  })[];
  performers: (MetadataPerformer & { creditFrom?: string })[];
};
export function toCatalog(
  records: CleanVersion[],
  reviews: Review[],
  collectedAt: string,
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
  const source = (id: string, url: string): MetadataSource => ({
    id: `llfans:${id}`,
    source: "llfans",
    sourceId: id,
    url,
    collectedAt,
  });
  const seen = new Set();
  for (const r of records) {
    const s = source(`song:${r.song_id}`, r.source_url),
      trackId = `llfans:track:${r.song_id}`;
    catalog.tracks.push({
      id: trackId,
      projectId: "love-live",
      subproject: r.series.map((s) => s.id).join(","),
      title: r.title,
      aliases: null,
      language: null,
      songType: "original",
      sourceType: "verified original",
      source: s,
      llfans: r,
    });
    const performerId = `llfans:artist-variant:${r.performer!.variant_id}`;
    const add = (
      id: string,
      name: string,
      kind: MetadataPerformer["kind"],
      source: MetadataSource,
    ) => {
      if (!seen.has(id)) {
        seen.add(id);
        catalog.performers.push({
          id,
          projectId: "love-live",
          name,
          kind,
          source,
        });
      }
    };
    add(
      performerId,
      r.performer!.name,
      r.actual_members.length === 1 ? "person" : "group",
      source(
        `artist-variant:${r.performer!.variant_id}`,
        `https://ll-fans.jp/data/artist/${r.performer!.artist_id}`,
      ),
    );
    const vocalistIds = r.actual_members.map((m) => {
      const id = `llfans:character:${m.character_id}`;
      add(id, m.name!, "person", s);
      return id;
    });
    catalog.versions.push({
      id: `llfans:version:${r.version_id}`,
      trackId,
      projectId: "love-live",
      performerIds: [performerId],
      vocalistIds: [...new Set(vocalistIds)],
      variant: [r.display_name],
      language: null,
      songType: "original",
      sources: [source(`version:${r.version_id}`, r.source_url)],
      llfans: r,
    });
  }
  return catalog;
}
export async function main(args: readonly string[]) {
  void args;
  const songs: SourceSong[] = JSON.parse(
      await readFile(`${root}/songs.raw.json`, "utf8"),
    ),
    dictionary: ArtistDictionary = JSON.parse(
      await readFile(`${root}/artists.raw.json`, "utf8"),
    ).data,
    download: DownloadReport & { finishedAt: string } = JSON.parse(
      await readFile(`${root}/download-report.json`, "utf8"),
    );
  if (!download.downloadComplete || songs.length !== download.apiTotal)
    throw Error("Download incomplete; import export refused");
  let evidence = {};
  try {
    evidence = JSON.parse(
      await readFile(`${root}/cover-evidence.json`, "utf8"),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const result = cleanSongs(songs, dictionary, evidence),
    catalog = toCatalog(result.records, result.reviews, download.finishedAt);
  validateCatalog(catalog);
  for (const [name, data] of Object.entries({
    "songs.import": result.records,
    "pending-review": result.reviews,
    "versions.enriched": result.candidates,
    excluded: result.excluded,
    "merged-versions": result.merged,
    catalog,
  }))
    await writeFile(
      `${root}/${name}.json`,
      JSON.stringify(data, null, 2) + "\n",
    );
  const vocal = result.candidates
    .flatMap((s) => s.versions)
    .filter((v) => !v.instrumental);
  const report = {
    ...download,
    artistVariants: dictionary.artistVariants.length,
    seriesCounts: dictionary.seriesList
      .filter((s) => download.seriesIds.includes(String(s.id)))
      .map((s) => ({
        ...s,
        songs: songs.filter((song) =>
          song.seriesIds.map(String).includes(String(s.id)),
        ).length,
      })),
    selectedSongs: result.records.length,
    excludedCoverVersions: result.excluded.filter((v) => v.reason === "cover")
      .length,
    excludedInstrumentalVersions: result.excluded.filter(
      (v) => v.reason === "instrumental",
    ).length,
    mergedVersions: result.merged.length,
    pendingSongs: result.reviews.length,
    missingFields: result.missing,
    versionReviewReasons: vocal.reduce<Record<string, number>>((o, v) => {
      for (const reason of v.review_reasons) o[reason] = (o[reason] || 0) + 1;
      return o;
    }, {}),
    cleaningComplete: result.reviews.length === 0,
    coverCountKnown: result.missing.coverStatus === 0,
    notice:
      "isOriginal is not a cover flag. Unknown cover status blocks final selection and import. Null version names are preserved; display_name is separately derived.",
  };
  await writeFile(
    `${root}/report.json`,
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
}
if (import.meta.main)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
