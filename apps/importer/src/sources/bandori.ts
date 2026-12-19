import { isDeepStrictEqual } from "node:util";
import type {
  Catalog,
  Collector,
  Http,
  ImportArtist,
  ImportSong,
  Review,
} from "../model.ts";
import { eachLimit } from "../pool.ts";
import { artistKey, artistText, mergeArtists, voiceName } from "../artists.ts";

/**
 * BanG Dream!：两个来源合并成一份目录。
 * - Bestdori（https://bestdori.com）：ガルパ（Girls Band Party）的全部歌曲，只取日服已上线的。
 *   tag：normal 为原创，anime 为翻唱，tie_up 为联动（算进翻唱区）。演唱者是 bandId 对应的乐队；
 *   bandId 24「コラボレーション」只是分类，不当演唱者。
 * - Moenotes（https://metadata.bdon.moe）：BanG Dream! Our Notes 的日服数据表。
 *   分类「オリジナル」为原创，バーチャル / J-POP / アニメ / ゲーム 算进翻唱区，其他分类交给人看。
 * 「[FULL] …」「[超高難易度 SPECIAL] …」是同一首歌的另一张谱面：同一乐队已有这首歌就不另收。
 * 合并：先放 Bestdori，再放 Moenotes。Moenotes 的一首，标题或别名与已有某首完全一致（只做 NFC 与去首尾空格），
 * 且演唱者相同时，命中一首就并入其别名并沿用 Bestdori 编号，命中多首交给人核对，无匹配才另收。
 * 原创归到分类「BanG Dream! › BanG Dream!原创曲」，翻唱归到「BanG Dream! › BanG Dream!翻唱曲」，选「BanG Dream!」时两类都有。原创 / 翻唱的口径沿用旧代码（git 841344d^ 的 metadata/sources/bandori）
 */

const BESTDORI = "https://bestdori.com";
const MOENOTES = "https://metadata.bdon.moe/jp/master/";
const COLLAB_BAND = "24";
const COVER_CATEGORIES = new Set(["バーチャル", "J-POP", "アニメ", "ゲーム"]);
const TABLE_CACHE_DAYS = 1;
// 角色详情只为取声优，变化很少
const CHARACTER_CACHE_DAYS = 30;
const CHARACTER_PARALLEL = 4;
const sourceFiles = {
  bestdoriSongs: BESTDORI + "/api/songs/all.7.json",
  bestdoriBands: BESTDORI + "/api/bands/all.1.json",
  // 主要角色（characterType 为 unique）；声优要逐个读详情
  bestdoriCharacters: BESTDORI + "/api/characters/main.3.json",
  characters: "MasterCharacter",
  music: "MasterLiveMusic",
  bands: "MasterBand",
  categories: "MasterLiveMusicCategory",
  texts: "MasterText",
};
const CHART_PREFIX = /^\s*\[[^\]]*(?:FULL|SPECIAL)[^\]]*\]\s*/i;

export interface BestdoriSong {
  tag: string;
  bandId: number;
  musicTitle: (string | null)[];
  publishedAt?: (string | null)[];
}
export type BestdoriBands = Record<string, { bandName: (string | null)[] }>;
export interface BestdoriCharacter {
  characterType?: string;
  characterName?: (string | null)[];
  firstName?: (string | null)[];
  nickname?: (string | null)[];
}
export interface BestdoriCharacterDetail {
  profile?: { characterVoice?: (string | null)[] } | null;
}

type Id = string | number;
export interface MoenotesTables {
  music: {
    id: Id;
    titleTextID: Id;
    bandIDs?: Id[];
    bandNameTextID?: Id;
    musicCategories?: Id[];
  }[];
  bands: { id: Id; nameTextID: Id }[];
  categories: { id: Id; textKey: Id }[];
  characters?: {
    id: Id;
    nameTextID: Id;
    shortNameTextID?: Id;
    voiceActorTextId?: Id;
  }[];
  texts: {
    id: Id;
    japanese?: string;
    english?: string;
    traditionalChinese?: string;
    simplifiedChinese?: string;
    korean?: string;
  }[];
}

const clean = (value: unknown) =>
  typeof value === "string" ? value.normalize("NFC").trim() : "";
const unique = (values: string[], except = "") =>
  [...new Set(values.map(clean))].filter((value) => value && value !== except);
// 合唱署名在两个来源里都写成「甲×乙」：每方各存一项，按来源顺序。只按「×」(U+00D7) 拆，
// 「、」「・」「/」可能是名字本身的一部分（ハロー、ハッピーワールド！），不拆
const credits = (values: string[]) =>
  unique(values.flatMap((value) => clean(value).split("×")));

interface Entry {
  song: ImportSong;
  kind: "original" | "cover";
}

const categoriesFor = (kind: Entry["kind"]) => [
  [
    "BanG Dream!",
    kind === "original" ? "BanG Dream!原创曲" : "BanG Dream!翻唱曲",
  ],
];

/** Bestdori → 目录条目（只取日服已上线的） */
export function fromBestdori(
  songs: Record<string, BestdoriSong>,
  bands: BestdoriBands,
  reviews: Review[],
): Entry[] {
  const out: Entry[] = [];
  const charts: Entry[] = [];
  for (const [id, song] of Object.entries(songs).sort(
    (a, b) => Number(a[0]) - Number(b[0]),
  )) {
    const raw = clean(song.musicTitle?.[0]);
    if (!raw || !song.publishedAt?.[0]) continue;
    // 「[FULL] …」「[超高難易度 SPECIAL] …」只是同一首歌的另一张谱面
    const title = raw.replace(CHART_PREFIX, "").trim() || raw;
    const kind = song.tag === "normal" ? "original" : "cover";
    const band = String(song.bandId);
    const artists =
      band === COLLAB_BAND ? [] : credits([clean(bands[band]?.bandName?.[0])]);
    const draft: ImportSong = {
      ref: "bestdori:music:" + id,
      group: null,
      title,
      artists,
      aliases: unique(song.musicTitle.slice(1) as string[], title),
      categories: categoriesFor(kind),
      note: `${BESTDORI}/info/songs/${id}`,
    };
    if (!artists.length) {
      reviews.push({
        kind: "missing_artist",
        ...draft,
        detail: `Bestdori 歌曲 ${id} 没有可用的演唱者（bandId ${band}）`,
      });
      continue;
    }
    if (
      title === raw &&
      out.some(
        (entry) =>
          entry.song.title === title &&
          isDeepStrictEqual(entry.song.artists, artists),
      )
    ) {
      reviews.push({
        kind: "duplicate_entry",
        ...draft,
        detail: "Bestdori 里同一乐队的同名歌曲重复录入，只收第一首",
      });
      continue;
    }
    (title === raw ? out : charts).push({ kind, song: draft });
  }
  // 谱面条目：同一乐队已有这首歌就不另收，没有的用去掉前缀的标题收
  for (const chart of charts) {
    const base = out.find(
      (entry) =>
        entry.song.title === chart.song.title &&
        isDeepStrictEqual(entry.song.artists, chart.song.artists),
    );
    if (!base) out.push(chart);
  }
  return out;
}

/** Moenotes（Our Notes 日服）→ 目录条目 */
export function fromMoenotes(
  tables: MoenotesTables,
  reviews: Review[],
): Entry[] {
  const texts = new Map(tables.texts.map((row) => [String(row.id), row]));
  const japanese = (id: Id | undefined) =>
    id === undefined || id === "" ? "" : clean(texts.get(String(id))?.japanese);
  const bands = new Map(
    tables.bands.map((row) => [String(row.id), japanese(row.nameTextID)]),
  );
  const categories = new Map(
    tables.categories.map((row) => [String(row.id), japanese(row.textKey)]),
  );
  const out: Entry[] = [];
  for (const music of [...tables.music].sort(
    (a, b) => Number(a.id) - Number(b.id),
  )) {
    const title = japanese(music.titleTextID);
    if (!title) continue;
    const ref = "moenotes:music:" + music.id;
    const names = (music.musicCategories ?? []).map(
      (id) => categories.get(String(id)) ?? "",
    );
    const kind = names.includes("オリジナル")
      ? "original"
      : names.some((name) => COVER_CATEGORIES.has(name))
        ? "cover"
        : null;
    const credit = japanese(music.bandNameTextID);
    const artists = credits(
      credit
        ? [credit]
        : (music.bandIDs ?? []).map((id) => bands.get(String(id)) ?? ""),
    );
    const row = texts.get(String(music.titleTextID));
    const aliases = unique(
      [
        row?.english,
        row?.traditionalChinese,
        row?.simplifiedChinese,
        row?.korean,
      ].filter((value): value is string => !!value && !/^Music_/.test(value)),
      title,
    );
    const song: ImportSong = {
      ref,
      group: null,
      title,
      artists,
      aliases,
      categories: kind ? categoriesFor(kind) : [["BanG Dream!"]],
      note: `https://bdon.moe/music/${music.id}`,
    };
    if (!kind) {
      reviews.push({
        ...song,
        kind: "unknown_category",
        detail: "Moenotes 分类：" + (names.join("、") || "无"),
      });
    } else if (!artists.length) {
      reviews.push({ ...song, kind: "missing_artist" });
    } else {
      out.push({ kind, song });
    }
  }
  return out;
}

/**
 * 一个角色：names 是能署在歌上的全名（Moenotes 的「ドロリス / 三角 初華」拆成两个），
 * shorts 是短名和昵称（曲库里个人署名多半只写名：沙綾、レイヤ），voice 是声优
 */
export interface BandoriCharacter {
  names: string[];
  shorts: string[];
  voice: string;
}

/** Bestdori 主要角色 → 角色；voices 是按角色编号读到的声优 */
export function bestdoriCharacters(
  characters: Record<string, BestdoriCharacter>,
  voices: Record<string, string>,
): BandoriCharacter[] {
  return Object.entries(characters)
    .filter(([, character]) => character.characterType === "unique")
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([id, character]) => ({
      names: [artistText(character.characterName?.[0])].filter(Boolean),
      shorts: [
        artistText(character.firstName?.[0]),
        artistText(character.nickname?.[0]),
      ].filter(Boolean),
      voice: voiceName(voices[id]),
    }));
}

/** Moenotes 角色表 → 角色；名字、简称和声优都是文本编号 */
export function moenotesCharacters(tables: MoenotesTables): BandoriCharacter[] {
  const texts = new Map(tables.texts.map((row) => [String(row.id), row]));
  const japanese = (id: Id | undefined) =>
    id === undefined || id === ""
      ? ""
      : artistText(texts.get(String(id))?.japanese);
  return [...(tables.characters ?? [])]
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((row) => ({
      // Ave Mujica 写作「舞台名 / 本名」
      names: japanese(row.nameTextID)
        .split(/\s+\/\s+/)
        .map(artistText)
        .filter(Boolean),
      shorts: [japanese(row.shortNameTextID)].filter(Boolean),
      voice: voiceName(japanese(row.voiceActorTextId)),
    }));
}

/**
 * 角色 → 演唱者：每个全名一行（别名是其他全名和声优），短名、昵称各一行（别名是全名和声优）。
 * 没有声优的角色不交；同一个短名对上两个不同角色的不交（对不准是谁）
 */
export function bandoriArtists(characters: BandoriCharacter[]): ImportArtist[] {
  const voiced = characters.filter((c) => c.voice && c.names.length);
  const rows = voiced.flatMap((character) => {
    const owner = artistKey(character.names[0]!);
    return [
      ...character.names.map((name) => ({
        owner,
        name,
        aliases: [
          ...character.names.filter((n) => n !== name),
          character.voice,
        ],
      })),
      ...character.shorts.map((name) => ({
        owner,
        name,
        aliases: [...character.names, character.voice],
      })),
    ];
  });
  const owners = new Map<string, Set<string>>();
  for (const row of rows)
    owners.set(
      artistKey(row.name),
      (owners.get(artistKey(row.name)) ?? new Set()).add(row.owner),
    );
  return mergeArtists(
    rows.filter((row) => owners.get(artistKey(row.name))!.size === 1),
  );
}

/** 合并两个来源（纯函数） */
export function mergeBandori(
  bestdori: Entry[],
  moenotes: Entry[],
  reviews: Review[],
): ImportSong[] {
  const merged = bestdori.map((entry) => ({
    ...entry,
    song: { ...entry.song },
  }));
  for (const entry of moenotes) {
    const titles = new Set([entry.song.title, ...entry.song.aliases]);
    const matches = merged.filter(
      (other) =>
        other.song.ref.startsWith("bestdori:") &&
        isDeepStrictEqual(other.song.artists, entry.song.artists) &&
        [other.song.title, ...other.song.aliases].some((t) => titles.has(t)),
    );
    if (matches.length > 1) {
      const refs = matches.map(({ song }) => song.ref);
      reviews.push({
        ...entry.song,
        kind: "ambiguous_match",
        matches: refs,
        detail: "对上了多首：" + refs.join("、"),
      });
      continue;
    }
    if (!matches.length) {
      merged.push(entry);
      continue;
    }
    const target = matches[0]!;
    target.song.aliases = unique(
      [...target.song.aliases, entry.song.title, ...entry.song.aliases],
      target.song.title,
    );
    if (target.kind !== entry.kind)
      reviews.push({
        kind: "type_conflict",
        ...target.song,
        detail: `Bestdori 判为${target.kind === "original" ? "原创" : "翻唱"}，Moenotes 判为${entry.kind === "original" ? "原创" : "翻唱"}；按 Bestdori`,
      });
  }
  return merged.map((entry) => entry.song);
}

async function readTable<T>(http: Http, name: string): Promise<T[]> {
  const data = await http.json<{ _allData?: unknown } | unknown[]>(
    MOENOTES + name + ".json",
    { cacheDays: TABLE_CACHE_DAYS },
  );
  const rows = Array.isArray(data) ? data : data._allData;
  if (!Array.isArray(rows)) throw new Error("Moenotes 数据表格式变了：" + name);
  // 不同版本的导出混用 _field 与 field
  return rows.map((row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key.replace(/^_/, ""), value]),
    ),
  ) as T[];
}

export const bandori: Collector = {
  source: "bandori",
  name: "BanG Dream!",
  async collect(http, onProgress) {
    // 每读完一份来源文件报一次进度，最后一步合并歌曲。
    const total = Object.keys(sourceFiles).length + 1;
    let done = 0;
    function completed<T>(value: T): T {
      onProgress({ done: ++done, total });
      return value;
    }
    const songs = completed(
      await http.json<Record<string, BestdoriSong>>(sourceFiles.bestdoriSongs),
    );
    const bands = completed(
      await http.json<BestdoriBands>(sourceFiles.bestdoriBands),
    );
    const characters = await http.json<Record<string, BestdoriCharacter>>(
      sourceFiles.bestdoriCharacters,
      { cacheDays: CHARACTER_CACHE_DAYS },
    );
    const voices: Record<string, string> = {};
    await eachLimit(
      Object.keys(characters).filter(
        (id) => characters[id]!.characterType === "unique",
      ),
      CHARACTER_PARALLEL,
      async (id) => {
        const detail = await http.json<BestdoriCharacterDetail>(
          `${BESTDORI}/api/characters/${id}.json`,
          { cacheDays: CHARACTER_CACHE_DAYS },
        );
        voices[id] = artistText(detail.profile?.characterVoice?.[0]);
      },
    );
    completed(characters);
    const tables: MoenotesTables = {
      music: completed(await readTable(http, sourceFiles.music)),
      bands: completed(await readTable(http, sourceFiles.bands)),
      categories: completed(await readTable(http, sourceFiles.categories)),
      texts: completed(await readTable(http, sourceFiles.texts)),
      characters: completed(await readTable(http, sourceFiles.characters)),
    };
    const reviews: Review[] = [];
    const out = completed(
      mergeBandori(
        fromBestdori(songs, bands, reviews),
        fromMoenotes(tables, reviews),
        reviews,
      ),
    );
    return {
      source: "bandori",
      songs: out,
      artists: bandoriArtists([
        ...bestdoriCharacters(characters, voices),
        ...moenotesCharacters(tables),
      ]),
      reviews,
      failures: [],
    } satisfies Catalog;
  },
};
