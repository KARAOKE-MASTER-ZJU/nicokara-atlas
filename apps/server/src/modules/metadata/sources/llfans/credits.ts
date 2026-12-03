import { createHash } from "node:crypto";
import type { ArtistDictionary, ArtistVariant, SourceSong } from "./graphql.js";
// 人工核验的原唱/翻唱证据映射表（按 song_id -> version_id 索引）
export type CoverEvidence = Record<
  string,
  { versions?: Record<string, { source_url: string; status: string }> }
>;
// LL-Fans 单曲待人工复核记录
export type Review = {
  song_id: string;
  title: string;
  reasons: string[];
  version_ids?: string[];
  source_url?: string;
};

type SourceVersion = SourceSong["songVersions"][number];
/**
 * 仅依据该演唱版本实际绑定的 characterCasts 生成成员与声优署名（角色表仅用于补全姓名与成员 ID，不扩散到整团）
 * @param artist 版本关联的艺人配置变体
 * @returns 实际参演角色及声优信息列表
 */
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
/**
 * 检查单条版本署名中缺失或存疑的字段，汇总需人工核对的原因列表
 * @param v 原始歌曲版本
 * @param artist 解析出的艺人配置变体
 * @param members 实际参演成员与声优列表
 * @returns 待复核原因标识列表
 */
function missingCredits(
  v: SourceVersion,
  artist: ArtistVariant | undefined,
  members: Cast,
) {
  const reasons = [];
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
/**
 * 扁平化版本关联的唱片/收录轨发行记录
 * @param version 原始歌曲版本
 * @returns 发行信息列表
 */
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
/**
 * 提取艺人配置变体的结构化署名描述
 * @param artist 艺人配置变体
 * @returns 归一化后的演唱者描述对象；未匹配到时返回 null
 */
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
/**
 * 将原始 GraphQL 歌曲版本规整为含署名、发行日期、伴奏判定和复核原因的干净结构
 * @param song 所属歌曲记录
 * @param v 原始版本记录
 * @param artist 解析出的艺人变体
 * @param series 系列 ID 到名称的映射
 * @param evidence 人工原唱/翻唱证据映射
 * @returns 清洗后的版本对象
 */
function describeVersion(
  song: SourceSong,
  v: SourceVersion,
  artist: ArtistVariant | undefined,
  series: Map<string, string>,
  evidence: CoverEvidence,
) {
  // 提取实际演唱成员、复核原因与最早发行日期
  const members = membersFor(artist);
  const reasons = missingCredits(v, artist, members);
  const releases = releasesFor(v);
  const released =
    releases
      .map((r) => r.released_at)
      .filter((r) => r && Number.isFinite(Date.parse(r)))
      .sort()[0] ?? null;
  // 关联外部人工原唱/翻唱证据；显式 Off Vocal/伴奏副标题仅用于排除纯伴奏，不当作翻唱结论
  const entry = evidence[String(song.id)]?.versions?.[String(v.id)];
  const coverStatus =
    entry?.source_url && ["original", "cover"].includes(entry.status)
      ? entry.status
      : "unknown";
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
// 清洗后的单个 LL-Fans 版本结构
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
/**
 * 批量清洗 LL-Fans 歌曲及其全部版本，并汇总各项字段缺失计数
 * @param songs 原始歌曲列表
 * @param dictionary 艺人变体与系列字典
 * @param evidence 可选的原唱/翻唱核验记录
 * @returns 清洗后的候选歌曲列表与缺失字段统计
 */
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
/**
 * 按 LL-Fans 约定以顿号「、」拆分联合署名（含「×」的组合名整体保留）
 * @param name 原始署名文本
 * @returns 去重后的独立署名数组
 */
export const splitLlFansSingers = (name: string) => [
  ...new Set(
    String(name)
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
/**
 * 为 LL-Fans 演唱者名称生成稳定的 20 位 SHA-256 哈希键
 * @param name 演唱者名称
 * @returns 20 位十六进制哈希字符串
 */
export const llFansSingerKey = (name: string) =>
  createHash("sha256").update(name).digest("hex").slice(0, 20);
