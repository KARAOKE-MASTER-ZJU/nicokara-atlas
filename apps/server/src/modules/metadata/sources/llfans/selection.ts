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

// 携带 LL-Fans 清洗后原始快照的扩展元数据目录
type Catalog = Omit<MetadataCatalog, "tracks" | "versions" | "performers"> & {
  tracks: (MetadataTrack & { llfans: CleanVersion })[];
  versions: (MetadataVersion & {
    llfans: CleanVersion;
    vocalistIds: string[];
  })[];
  performers: (MetadataPerformer & { creditFrom?: string })[];
};
// 选版模式：verified-original 为人工核验原唱，selected-by-id 为按最小版本 ID 选版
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

/**
 * 向目录登记单条版本的主署名实体及全部参演角色实体
 * @param catalog 目标目录
 * @param seen 已写入的演唱者 ID 集合
 * @param record 清洗后的版本记录
 * @param songSource 所属歌曲的来源引用
 * @param collectedAt 采集时间
 * @returns 主署名实体 ID 与实际参演角色 ID 列表
 */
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

/**
 * 将单条选中版本转换为目录中的曲目、演唱者与版本条目
 * @param catalog 目标目录
 * @param seen 已写入的演唱者 ID 集合
 * @param record 清洗后的版本记录
 * @param mode 选版模式
 * @param collectedAt 采集时间
 */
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

/**
 * 将选出的 LL-Fans 版本与复核记录组装为标准 MetadataCatalog
 * @param records 选中的版本记录列表
 * @param reviews 待复核记录列表
 * @param collectedAt 采集时间（ISO 字符串）
 * @param mode 选版模式（默认为 verified-original）
 * @returns 组装完成的扩展元数据目录
 */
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
  // 按最小 ID 模式入库时，将顿号分隔的联合署名拆分为独立演唱者实体
  if (mode === "selected-by-id") splitEnsembleCredits(catalog);
  return catalog;
}

/**
 * 将目录中顿号连接的联合署名拆分为独立的演唱者条目，并剔除不再被引用的原组合条目
 * @param catalog 待拆分的目录（原地修改）
 */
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

/**
 * 从具名非伴奏版本中按数值选出最小的来源版本 ID
 * @param versions 单曲下的全部清洗后版本
 * @returns 版本 ID 最小的具名演唱版本；无合格版本时返回 undefined
 */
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

/**
 * 为每首在收录范围内的 LL 歌曲按最小版本 ID 选定默认署名版本，无合格版本的进入待复核列表
 * @param songs 原始 LL-Fans 歌曲列表
 * @param dictionary 艺人变体与系列字典
 * @param collectedAt 采集时间（ISO 字符串）
 * @returns 选中列表、标准目录、待复核列表、缺失统计与排除明细
 */
export function selectLlFans(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  collectedAt: string,
) {
  const { candidates, missing } = describeSongs(songs, dictionary);
  const selected = [];
  const reviews = [];
  // 按歌曲 ID 升序遍历：跳过排除名单，为每首歌选出最小 ID 的具名非伴奏版本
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
