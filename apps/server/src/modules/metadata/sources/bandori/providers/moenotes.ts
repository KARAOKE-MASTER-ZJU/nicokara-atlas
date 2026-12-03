import type { HttpClient } from "@/modules/metadata/collection/http-client.js";
import { key } from "@/modules/metadata/identity.js";
import {
  sourceReference,
  type SongEvidence,
  type PerformerCredit,
  type BandoriCollectionReport,
} from "./evidence.js";

const origin = "https://metadata.bdon.moe";
// Moenotes 各区域数据表索引地址
export const moenotesIndex = origin + "/index.json";
type Id = string | number;
interface TextRow {
  id: Id;
  japanese?: string;
  english?: string;
  traditionalChinese?: string;
  simplifiedChinese?: string;
  korean?: string;
}
interface NamedRow {
  id: Id;
  nameTextID: Id;
}
interface Music {
  id: Id;
  titleTextID: Id;
  bandNameTextID?: Id;
  bandIDs: Id[];
  vocalCharacterIDs?: Id[];
  musicCategories?: Id[];
  anotherVocalIDs?: Id[];
}
interface Category {
  id: Id;
  textKey: Id;
}

/**
 * 读取 Moenotes 单张主数据表，并统一剥离各区导出中可能存在的前导下划线字段名（_field -> field）
 * @param http 采集 HTTP 客户端
 * @param base 当前区域数据根路径
 * @param name 表名（不含 .json）
 * @returns 采集时间与字段规范化后的行数组
 */
async function readTable<T>(http: HttpClient, base: string, name: string) {
  const response = await http.request<
    { _allData?: unknown } | Record<string, unknown>[]
  >(base + name + ".json");
  const rows =
    (!Array.isArray(response.data) && response.data._allData) || response.data;
  if (!Array.isArray(rows)) throw new Error("Invalid " + name);
  // 不同区域的数据包对同一字段混用 _field 和 field，此处统一去掉前导下划线
  return {
    collectedAt: response.collectedAt,
    rows: rows.map(
      (row: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(row).map(([field, value]) => [
            field.replace(/^_/, ""),
            value,
          ]),
        ) as T,
    ),
  };
}

/**
 * 加载单个区域的曲目、乐队、角色、多语文本及分类主表，并构造文本取值器
 * @param http 采集 HTTP 客户端
 * @param base 当前区域数据根路径
 * @param jpOnly 是否仅取日文文案
 * @returns 区域主表索引与文本查找函数
 */
async function loadRegion(http: HttpClient, base: string, jpOnly: boolean) {
  const songs = await readTable<Music>(http, base, "MasterLiveMusic");
  const bands = await readTable<NamedRow>(http, base, "MasterBand");
  const characters = await readTable<NamedRow>(http, base, "MasterCharacter");
  const labels = await readTable<TextRow>(http, base, "MasterText");
  const categories = await readTable<Category>(
    http,
    base,
    "MasterLiveMusicCategory",
  );
  const texts = new Map(labels.rows.map((row) => [row.id, row]));
  const label = (id: Id | undefined) => {
    const row = id === undefined ? undefined : texts.get(id);
    if (jpOnly) return row?.japanese || null;
    return (
      row?.japanese ||
      row?.english ||
      row?.traditionalChinese ||
      row?.simplifiedChinese ||
      row?.korean ||
      null
    );
  };
  return {
    songs,
    bands: new Map(bands.rows.map((row) => [row.id, row.nameTextID])),
    characters: new Map(characters.rows.map((row) => [row.id, row.nameTextID])),
    texts,
    label,
    categories: categories.rows,
  };
}
type Region = Awaited<ReturnType<typeof loadRegion>>;
interface RegionContext {
  tables: Region;
  region: string;
  base: string;
  jpOnly: boolean;
}
function characterCredit(id: Id, tables: Region): PerformerCredit | null {
  const name = tables.label(tables.characters.get(id));
  if (!name) return null;
  return {
    name,
    kind: "person",
    source: sourceReference(
      "moenotes",
      "character:" + id,
      "https://bdon.moe/characters/" + id,
      tables.songs.collectedAt,
    ),
  };
}
function groupCredits(
  song: Music,
  { tables, base }: RegionContext,
): PerformerCredit[] {
  const names = song.bandNameTextID
    ? [tables.label(song.bandNameTextID)]
    : song.bandIDs.map((id) => tables.label(tables.bands.get(id)));
  return names
    .filter((name): name is string => Boolean(name))
    .map((name) => ({
      name,
      kind: "group",
      source: sourceReference(
        "moenotes",
        "band:" + key(name),
        base + "MasterBand.json",
        tables.songs.collectedAt,
      ),
    }));
}

/**
 * 将单首 Moenotes 歌曲的默认版与各独唱替换版（anotherVocalIDs）分别转为 SongEvidence 提交给 record
 * @param song 原始歌曲表记录
 * @param context 当前区域主表上下文
 * @param record 接收歌曲证据的回调
 * @param unknownVocal 无法解析的替换人声角色回调
 */
function recordSong(
  song: Music,
  context: RegionContext,
  record: (song: SongEvidence) => void,
  unknownVocal: (source: string, id: Id) => void,
) {
  // 解析主标题、来源引用与跨语种别名（过滤形如 Music_Title_123 的占位键）
  const { tables, region, jpOnly } = context;
  const title = tables.label(song.titleTextID);
  if (!title) throw new Error("Missing title " + song.id);
  const source = sourceReference(
    "moenotes",
    "music:" + song.id + ":region:" + region,
    "https://bdon.moe/music/" + song.id,
    tables.songs.collectedAt,
  );
  const aliases = jpOnly
    ? []
    : Object.values(tables.texts.get(song.titleTextID) ?? {}).filter(
        (v: unknown): v is string =>
          typeof v === "string" &&
          Boolean(v) &&
          v !== song.titleTextID &&
          v !== title &&
          !/^Music_(Tilte|Title)_\d+$/.test(v),
      );
  // 分类映射规则：仅「オリジナル / Original」判定为原创，其余分类（如 J-POP、动画）属曲风/出处，不据此推测翻唱
  const categories = (song.musicCategories ?? []).map((id) =>
    tables.label(
      tables.categories.find((category) => category.id === id)?.textKey,
    ),
  );
  const songType =
    categories.includes("オリジナル") || categories.includes("Original")
      ? "original"
      : null;
  const sourceType = categories.join(",");
  // 输出默认乐队与人声角色版本
  const vocalists = (song.vocalCharacterIDs ?? [])
    .map((id) => characterCredit(id, tables))
    .filter((credit) => credit !== null);
  record({
    title,
    aliases: [...new Set(aliases)],
    performers: groupCredits(song, context),
    vocalists,
    source,
    songType,
    sourceType,
    basis: "source_band_and_vocal_character_credit",
  });
  // anotherVocalIDs 对应游戏内可单独切换的角色独唱版，必须按角色逐条输出而不能合为合唱
  for (const id of song.anotherVocalIDs ?? []) {
    const person = characterCredit(id, tables);
    if (!person) {
      unknownVocal(source.id, id);
      continue;
    }
    record({
      title,
      aliases,
      performers: [person],
      vocalists: [person],
      source: {
        ...source,
        id: source.id + ":another:" + id,
        sourceId: source.sourceId + ":another:" + id,
      },
      songType,
      sourceType,
      basis: "explicit_alternate_vocal",
    });
  }
}
interface MoenotesRun {
  counts: BandoriCollectionReport["sourceCounts"];
  record(song: SongEvidence): void;
  unknownVocal(source: string, id: Id): void;
  attempt(stage: string, url: string, work: () => Promise<void>): Promise<void>;
}

/**
 * 校验 Moenotes 双域名 robots.txt 后按区域抓取全部曲目主表并输出歌曲证据
 * @param http 采集 HTTP 客户端
 * @param jpOnly 是否仅抓取日服（jp）目录
 * @param run 计数与事件回调集合
 */
export async function collectMoenotes(
  http: HttpClient,
  jpOnly: boolean,
  { counts, record, unknownVocal, attempt }: MoenotesRun,
) {
  await http.verifyPolicy("https://bdon.moe");
  await http.verifyPolicy(origin);
  const { data } = await http.request<{
    regions: Record<string, { path: string }>;
  }>(moenotesIndex);
  const seen = new Set<Id>();
  const regionCounts: Record<string, number> = {};
  counts.moenotesRegions = regionCounts;
  if (jpOnly && !data.regions.jp)
    throw new Error("Moenotes JP directory is missing");
  // 逐区域加载主表并转换曲目记录，单区异常交由 attempt 捕获留痕
  for (const [region, entry] of Object.entries(data.regions)) {
    if (jpOnly && region !== "jp") continue;
    const base = origin + entry.path;
    await attempt("moenotes:" + region, base, async () => {
      const tables = await loadRegion(http, base, jpOnly);
      regionCounts[region] = tables.songs.rows.length;
      for (const song of tables.songs.rows) {
        seen.add(song.id);
        recordSong(
          song,
          { tables, region, base, jpOnly },
          record,
          unknownVocal,
        );
      }
    });
  }
  counts.moenotes = seen.size;
}
