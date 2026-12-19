import type {
  Catalog,
  Collector,
  ImportArtist,
  ImportSong,
  Review,
} from "../model.ts";
import { eachLimit } from "../pool.ts";
import { artistText, mergeArtists, voiceName } from "../artists.ts";

/**
 * IDOL M@STER：fujiwarahaji（https://fujiwarahaji.me，数据 CC BY-NC 4.0）的 v4 API。
 * 目录 list?type=music 里只收 8 个品牌（cover、remix 等不收），每首歌读 music?id= 取关联偶像（member）。
 * 一首歌 = fujiwarahaji 的一首歌；演唱者是它关联的偶像（可能跨版本），用「、」连接；
 * 声优名义的歌（只列了声优）用声优名；超过 10 人的（全员曲、总主题曲）写品牌名。
 * 口径沿用旧代码（git 841344d^ 的 metadata/sources/fuji）
 */

const API = "https://api.fujiwarahaji.me/v4/";
const REF = "fujiwarahaji:music:";
const DETAIL_CACHE_DAYS = 30;
// 关联偶像超过这么多人时，演唱者写品牌名
export const MAX_LISTED_MEMBERS = 10;
// 同时发出的详情请求数上限（实际频率仍由 http.ts 的间隔与并发控制）
const PARALLEL = 8;
// 品牌（music_type）→ 系列标签
export const BRANDS: Readonly<Record<string, string>> = {
  "876": "876",
  as: "765AS",
  sidem: "SideM",
  joint: "アイマス合同",
  sc: "シャイニーカラーズ",
  cg: "シンデレラガールズ",
  ml: "ミリオンライブ！",
  gakuen: "学園アイドルマスター",
};
// 不收：5728 SC《Message》（保留 CG《Message》194，2026-10-13 约定）
export const EXCLUDED = new Set(["5728"]);
// 已核实的同曲重复编号：只留前者
export const DUPLICATES = new Map([
  ["7938", "3484"], // アクセルレーション
  ["8065", "3506"], // Large Size Party
]);

export interface FujiListRow {
  song_id: number | string;
  name: string;
  music_type: string;
}
export interface FujiDetail {
  song_id: number | string;
  name: string;
  music_type: string;
  kana?: string;
  member?: { type?: string; name?: string; tax_id?: number | string }[];
}

export interface FujiIdol {
  name?: string;
  cv?: string;
}

/** 偶像列表 → 演唱者：每个偶像一行，别名是声优；没有声优的不交 */
export function artistsFromIdols(idols: FujiIdol[]): ImportArtist[] {
  return mergeArtists(
    idols.map((idol) => ({
      name: artistText(idol.name),
      aliases: [voiceName(idol.cv)],
    })),
  );
}

const clean = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/** 目录里要收的歌：8 个品牌，去掉排除与重复的 */
export function planDirectory(list: FujiListRow[]) {
  const rows = new Map<string, FujiListRow>();
  for (const row of list) {
    const id = String(row.song_id);
    if (!BRANDS[row.music_type] || EXCLUDED.has(id) || DUPLICATES.has(id))
      continue;
    rows.set(id, row);
  }
  return [...rows.values()].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  );
}

/** 一首歌的详情 → 目录条目（纯函数） */
export function toSong(
  detail: FujiDetail,
  reviews: Review[],
): ImportSong | null {
  const id = String(detail.song_id);
  const title = clean(detail.name);
  const brand = BRANDS[detail.music_type];
  if (!title || !brand) return null;
  const names = (type: string) => [
    ...new Set(
      (detail.member ?? [])
        .filter((person) => person.type === type)
        .map((person) => clean(person.name))
        .filter(Boolean),
    ),
  ];
  // 声优名义的歌（电台歌曲等）只列声优，没有偶像
  const idols = names("idol");
  const members = idols.length ? idols : names("cv");
  // 全员曲、总主题曲（关联偶像很多）一般不会按角色找，演唱者直接写品牌名
  const artists = members.length > MAX_LISTED_MEMBERS ? [brand] : members;
  const song = {
    ref: REF + id,
    group: null,
    title,
    artists,
    aliases: [],
    categories: [["偶像大师", brand]],
    note: `https://fujiwarahaji.me/music/${detail.music_type}/${id}`,
  };
  if (!members.length)
    reviews.push({
      ...song,
      kind: "imported_without_artist",
      detail: "fujiwarahaji 没有列出演唱的偶像或声优",
    });
  return song;
}

export const imas: Collector = {
  source: "imas",
  name: "偶像大师",
  async collect(http, onProgress, context) {
    const all = planDirectory(
      await http.json<FujiListRow[]>(API + "list?type=music"),
    );
    // 导入过的歌不再读详情
    const known = (await context?.known?.(REF)) ?? new Set<string>();
    const list = all.filter((row) => !known.has(REF + row.song_id));
    // 按目录顺序存结果，并发读完后再依次整理，结果与请求先后无关
    const details: (FujiDetail | Catalog["failures"][number])[] = [];
    let done = 0;
    await eachLimit(list, PARALLEL, async (row, index) => {
      const url = API + "music?id=" + row.song_id;
      try {
        const detail = await http.json<FujiDetail>(url, {
          cacheDays: DETAIL_CACHE_DAYS,
        });
        if (String(detail.song_id) !== String(row.song_id))
          throw new Error("返回的歌曲编号对不上");
        details[index] = detail;
      } catch (error) {
        if (/被拦截/.test((error as Error).message)) throw error;
        details[index] = {
          stage: "music",
          url,
          reason: (error as Error).message,
        };
      }
      onProgress({ done: ++done, total: list.length });
    });
    const songs: ImportSong[] = [];
    const reviews: Review[] = [];
    const failures: Catalog["failures"] = [];
    for (const item of details) {
      if ("stage" in item) failures.push(item);
      else {
        const song = toSong(item, reviews);
        if (song) songs.push(song);
      }
    }
    // 偶像和声优的对照一次读全（list?type=idol），不随新歌多少变化
    const artists = artistsFromIdols(
      await http.json<FujiIdol[]>(API + "list?type=idol"),
    );
    return {
      source: "imas",
      total: all.length - list.length + songs.length,
      songs,
      artists,
      reviews,
      failures,
    };
  },
};
