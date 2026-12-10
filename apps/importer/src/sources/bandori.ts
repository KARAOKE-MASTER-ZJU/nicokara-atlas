import { isDeepStrictEqual } from "node:util";
import type { Catalog, Collector, Http, ImportSong, Review } from "../model.ts";

/**
 * BanG Dream!：两个来源合并成一份目录。
 * - Bestdori（https://bestdori.com）：ガルパ（Girls Band Party）的全部歌曲，只取日服已上线的。
 *   tag：normal 为原创，anime 为翻唱，tie_up 为联动（算进翻唱区）。演唱者是 bandId 对应的乐队；
 *   bandId 24「コラボレーション」只是分类，不当演唱者。
 * - Moenotes（https://metadata.bdon.moe）：BanG Dream! Our Notes 的日服数据表。
 *   分类「オリジナル」为原创，バーチャル / J-POP / アニメ / ゲーム 算进翻唱区，其他分类交给人看。
 * 「[FULL] …」「[超高難易度 SPECIAL] …」是同一首歌的另一张谱面：同一乐队已有这首歌就不另收。
 * 合并：先放 Bestdori，再放 Moenotes。Moenotes 的一首，标题或别名与已有某首完全一致（只做 NFC 与去首尾空格），
 * 且演唱者相同，就算同一首：别名并入，编号沿用 Bestdori 的；否则单独成一首。
 * 原创归到分类「BanG Dream! › BanG Dream!原创曲」，翻唱归到「BanG Dream! › BanG Dream!翻唱曲」，选「BanG Dream!」时两类都有。原创 / 翻唱的口径沿用旧代码（git 841344d^ 的 metadata/sources/bandori）
 */

const BESTDORI = "https://bestdori.com";
const MOENOTES = "https://metadata.bdon.moe/jp/master/";
const COLLAB_BAND = "24";
const COVER_CATEGORIES = new Set(["バーチャル", "J-POP", "アニメ", "ゲーム"]);
const TABLE_CACHE_DAYS = 1;
const sourceFiles = {
  bestdoriSongs: BESTDORI + "/api/songs/all.7.json",
  bestdoriBands: BESTDORI + "/api/bands/all.1.json",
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
    const artist =
      band === COLLAB_BAND ? "" : clean(bands[band]?.bandName?.[0]);
    if (!artist) {
      reviews.push({
        kind: "missing_artist",
        ref: "bestdori:music:" + id,
        title,
        detail: `Bestdori 歌曲 ${id} 没有可用的演唱者（bandId ${band}）`,
      });
      continue;
    }
    if (
      title === raw &&
      out.some(
        (entry) =>
          entry.song.title === title && entry.song.artists[0] === artist,
      )
    ) {
      reviews.push({
        kind: "duplicate_entry",
        ref: "bestdori:music:" + id,
        title,
        detail: "Bestdori 里同一乐队的同名歌曲重复录入，只收第一首",
      });
      continue;
    }
    (title === raw ? out : charts).push({
      kind,
      song: {
        ref: "bestdori:music:" + id,
        group: null,
        title,
        artists: [artist],
        aliases: unique(song.musicTitle.slice(1) as string[], title),
        categories: categoriesFor(kind),
        note: `${BESTDORI}/info/songs/${id}`,
      },
    });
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
    if (!kind) {
      reviews.push({
        kind: "unknown_category",
        ref,
        title,
        detail: "Moenotes 分类：" + (names.join("、") || "无"),
      });
      continue;
    }
    const credit = japanese(music.bandNameTextID);
    const artists = credit
      ? [credit]
      : unique((music.bandIDs ?? []).map((id) => bands.get(String(id)) ?? ""));
    if (!artists.length) {
      reviews.push({ kind: "missing_artist", ref, title });
      continue;
    }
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
    out.push({
      kind,
      song: {
        ref,
        group: null,
        title,
        artists,
        aliases,
        categories: categoriesFor(kind),
        note: `https://bdon.moe/music/${music.id}`,
      },
    });
  }
  return out;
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
    if (matches.length !== 1) {
      if (matches.length > 1)
        reviews.push({
          kind: "ambiguous_match",
          ref: entry.song.ref,
          title: entry.song.title,
          detail: "对上了多首：" + matches.map((m) => m.song.ref).join("、"),
        });
      merged.push(entry);
      continue;
    }
    const target = matches[0]!;
    if (target.kind !== entry.kind)
      reviews.push({
        kind: "type_conflict",
        ref: target.song.ref,
        title: target.song.title,
        detail: `Bestdori 判为${target.kind === "original" ? "原创" : "翻唱"}，Moenotes 判为${entry.kind === "original" ? "原创" : "翻唱"}；按 Bestdori`,
      });
    target.song.aliases = unique(
      [...target.song.aliases, entry.song.title, ...entry.song.aliases],
      target.song.title,
    );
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
    const tables: MoenotesTables = {
      music: completed(await readTable(http, sourceFiles.music)),
      bands: completed(await readTable(http, sourceFiles.bands)),
      categories: completed(await readTable(http, sourceFiles.categories)),
      texts: completed(await readTable(http, sourceFiles.texts)),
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
      reviews,
      failures: [],
    } satisfies Catalog;
  },
};
