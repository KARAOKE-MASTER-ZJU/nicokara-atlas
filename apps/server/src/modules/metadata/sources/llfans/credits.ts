import { createHash } from "node:crypto";
import type { ArtistDictionary, ArtistVariant, SourceSong } from "./graphql.js";
export type CoverEvidence = Record<
  string,
  { versions?: Record<string, { source_url: string; status: string }> }
>;
export type Review = {
  song_id: string;
  title: string;
  reasons: string[];
  version_ids?: string[];
  source_url?: string;
};

type SourceVersion = SourceSong["songVersions"][number];
function membersFor(artist: ArtistVariant | undefined) {
  const set = artist?.artistConfigurationCastSet;
  const config = set?.artistConfiguration;
  const characters = new Map(
    (config?.characters || []).map((c) => [String(c.id), c]),
  );
  return (set?.characterCasts || []).map((cc) => ({
    character_id: String(cc.characterId),
    member_id: characters.get(String(cc.characterId))?.member?.id ?? null,
    name: characters.get(String(cc.characterId))?.fullName ?? null,
    character_cast_id: String(cc.id),
    credit_title: cc.title,
    cv: cc.cast ? { id: String(cc.cast.id), name: cc.cast.fullName } : null,
  }));
}
type Cast = ReturnType<typeof membersFor>;
function missingCredits(
  v: SourceVersion,
  artist: ArtistVariant | undefined,
  members: Cast,
) {
  const reasons = [];
  // Only a version's exact cast-set is counted. Configuration characters only supply names.
  if (v.artistVariantId && !artist) reasons.push("unresolved_artist_variant");
  if (!members.length) reasons.push("actual_members_unconfirmed");
  if (members.some((m) => !m.name)) reasons.push("member_name_missing");
  if (members.some((m) => !m.cv?.name)) reasons.push("cv_missing");
  if (new Set(members.map((m) => m.character_id)).size !== members.length)
    reasons.push("multiple_casts_for_character");
  if (
    artist?.artistConfigurationCastSet.artistConfiguration?.supportingCasts
      ?.length
  )
    reasons.push("supporting_cast_vocal_participation_unconfirmed");
  return reasons;
}
function releasesFor(version: SourceVersion) {
  return version.discTracks.map((d) => ({
    disc_track_id: d.id,
    disc_id: d.disc.id,
    discography_version_id: d.disc.discographyVersion.id,
    edition_name: d.disc.discographyVersion.name,
    discography_id: d.disc.discographyVersion.discography.id,
    name: d.disc.discographyVersion.discography.name,
    released_at: d.disc.discographyVersion.discography.releasedAt,
  }));
}
function emptyMissingCounts() {
  return {
    coverStatus: 0,
    versionArtist: 0,
    actualMembers: 0,
    memberName: 0,
    cv: 0,
    releaseDate: 0,
    versionName: 0,
  };
}
function describePerformer(artist: ArtistVariant | undefined) {
  const config = artist?.artistConfigurationCastSet.artistConfiguration;
  return artist
    ? {
        variant_id: String(artist.id),
        name: artist.displayName,
        artist_id: config?.artist.id,
        artist_name: config?.artist.name,
        configuration_id: config?.id,
        configuration_name: config?.name,
        configuration_note: config?.note,
        cast_set_id: artist.artistConfigurationCastSet.id,
        cast_set_name: artist.artistConfigurationCastSet.name,
        cast_set_note: artist.artistConfigurationCastSet.note,
      }
    : null;
}
function describeVersion(
  song: SourceSong,
  v: SourceVersion,
  artist: ArtistVariant | undefined,
  series: Map<string, string>,
  evidence: CoverEvidence,
) {
  const members = membersFor(artist);
  const reasons = missingCredits(v, artist, members);
  const releases = releasesFor(v);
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
    performer: describePerformer(artist),
    actual_members: members,
    actual_singer_count: reasons.length
      ? null
      : new Set(members.map((m) => m.cv?.id)).size,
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
}
export type CleanVersion = ReturnType<typeof describeVersion>;

function countMissing(
  version: CleanVersion,
  missing: ReturnType<typeof emptyMissingCounts>,
) {
  if (version.cover_status === "unknown" && !version.instrumental)
    missing.coverStatus++;
  if (version.review_reasons.includes("unresolved_artist_variant"))
    missing.versionArtist++;
  if (!version.actual_members.length && !version.instrumental)
    missing.actualMembers++;
  missing.memberName += version.actual_members.filter(
    (member) => !member.name,
  ).length;
  missing.cv += version.actual_members.filter(
    (member) => !member.cv?.name,
  ).length;
  if (!version.released_on) missing.releaseDate++;
  if (version.version_name === null) missing.versionName++;
}
export function describeSongs(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  evidence: CoverEvidence = {},
) {
  const artists = new Map(
    dictionary.artistVariants.map((artist) => [String(artist.id), artist]),
  );
  const series = new Map(
    dictionary.seriesList.map((item) => [String(item.id), item.name]),
  );
  const missing = emptyMissingCounts();
  const candidates = songs.map((song) => ({
    song_id: String(song.id),
    title: song.name,
    versions: song.songVersions.map((version) => {
      const entry = describeVersion(
        song,
        version,
        artists.get(String(version.artistVariantId)),
        series,
        evidence,
      );
      countMissing(entry, missing);
      return entry;
    }),
  }));
  return { candidates, missing };
}
// The provider separates singers with "、". A collaboration name containing "×" is a single credit.
export const splitLlFansSingers = (name: string) => [
  ...new Set(
    String(name)
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
export const llFansSingerKey = (name: string) =>
  createHash("sha256").update(name).digest("hex").slice(0, 20);
