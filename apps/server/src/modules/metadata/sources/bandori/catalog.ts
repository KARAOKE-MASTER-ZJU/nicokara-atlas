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
// 邦邦多源合并用的元数据目录（曲目、演唱者、版本均带完整来源与人声字段）
export interface BandoriCatalog extends MetadataCatalog {
  tracks: Track[];
  performers: Performer[];
  versions: Version[];
}
// 已将演唱者解析为目录 ID 的单条歌曲采集记录
export interface SongRecord extends Omit<
  SongEvidence,
  "performers" | "vocalists"
> {
  performerIds: string[];
  vocalistIds?: string[];
}

/**
 * 创建空的 BanG Dream! 元数据目录（包含 Bestdori 与 Moenotes 双来源声明）
 * @returns 初始化完成的 BandoriCatalog
 */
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

/**
 * 在目录中按同类型与来源 ID/名称别名复用或新建演唱者实体
 * @param catalog 目标邦邦目录
 * @param credit 演唱者署名证据
 * @returns 目录内的演唱者 ID
 */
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

/**
 * 将单条原始歌曲证据中的组合与人声角色登记进目录，转换为带稳定演唱者 ID 的 SongRecord
 * @param catalog 目标邦邦目录
 * @param song 原始采集歌曲证据
 * @returns 归一化后的 SongRecord
 */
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

/**
 * 查找同时满足“标题/别名精确重合”且“存在完全一致演唱者组合版本”的已有曲目
 * @param catalog 目标邦邦目录
 * @param song 待归并歌曲记录
 * @param titles 规范化后的主标题与别名列表
 * @returns 命中的候选曲目列表
 */
function matchingTracks(
  catalog: BandoriCatalog,
  song: SongRecord,
  titles: string[],
) {
  // 跨库合并仅在标题重合且排序后的演唱者 ID 列表完全一致时成立，防止同名不同歌误并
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

/**
 * 向目录新增曲目，并在出现同名不同演唱者曲目时登记待复核
 * @param catalog 目标邦邦目录
 * @param song 歌曲记录
 * @returns 新建的曲目对象
 */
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

/**
 * 跨库对账曲目：唯一命中时合并别名、来源与作品类型（类型冲突则置空并记复核），否则新建曲目
 * @param catalog 目标邦邦目录
 * @param song 待归并歌曲记录
 * @returns 归并后对应的曲目记录
 */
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
  // 双库原唱/翻唱分类冲突时清空 songType 并标记 typeConflict，交人工判断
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

/**
 * 将多源歌曲记录依次归并到邦邦目录的曲目与版本集合中
 * @param catalog 目标邦邦目录
 * @param records 已完成署名解析的歌曲记录列表
 */
export function mergeRecords(catalog: BandoriCatalog, records: SongRecord[]) {
  for (const song of records) {
    const track = reconcileTrack(catalog, song);
    // 缺少明确演唱者时仅保留曲目并登记待复核，不生成空署名版本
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
