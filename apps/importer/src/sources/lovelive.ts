import type {
  Catalog,
  Collector,
  Http,
  ImportArtist,
  ImportSong,
  Review,
} from "../model.ts";
import { eachLimit } from "../pool.ts";
import { artistText, mergeArtists, voiceName } from "../artists.ts";

/**
 * LoveLive!：LL-Fans（https://ll-fans.jp）。
 * 2026-12 起它不再公开 GraphQL 接口：曲目列表第 1 页嵌在 /data/song 页面里，之后用 /data/song/pages?page=N（JSON，每页 20 首），
 * 每首歌的系列与各版本演唱者从歌曲页面里嵌入的数据读取（页面在本地缓存 30 天）。
 *
 * 只收原唱：LL-Fans 标了 isOriginal 的版本全收（如 Liella! 两位成员同时发行的两个版本），
 * 一个都没标的（较新的曲目）取编号最小的具名版本，与旧代码一致。按演唱者合并，
 * 同一曲目的几个原唱版本用同曲组关联。个人 Mix、其他组合的翻唱版、纯伴奏都不收
 */

const ORIGIN = "https://ll-fans.jp";
const MAX_PAGES = 500;
const DETAIL_CACHE_DAYS = 30;
// 同时发出的页面请求数上限（实际频率仍由 http.ts 的间隔与并发控制）
const PARALLEL = 8;
// 人工约定不收的曲目：249 As Time Goes By（保留人工排除）、625 广播体操
export const EXCLUDED = new Map([
  ["249", "人工排除"],
  ["625", "广播体操，不收进可唱曲库"],
]);

export interface LlSongDetail {
  id: string;
  name: string;
  series: { id: string; name: string }[];
  songVersions: {
    id: string;
    name: string | null;
    subtitleString: string | null;
    isOriginal: boolean;
    artistVariant: { id: string; displayName: string } | null;
  }[];
}
// /data/cast：每位声优配过的角色
export interface LlCast {
  fullName: string;
  characterCasts: {
    character: {
      fullName: string;
      member: { series: { id: string } | null } | null;
    };
  }[];
}
// スクールアイドルミュージカル（LL-Fans 系列编号 5）：每年公演换演员，歌署的是「演员（角色役）」。
// 角色名本身不建行（会把各届演员的歌混在一起），按署名的写法给每位演员各建一行
export const MUSICAL_SERIES = "5";

/**
 * 声优列表 → 演唱者：每个角色一行，别名是配过它的声优（换过声优的历任都列上）。
 * 音乐剧的角色改为「演员（角色役）」一行，别名是演员名和角色名，和歌上的署名对得上
 */
export function artistsFromCasts(casts: LlCast[]): ImportArtist[] {
  return mergeArtists(
    casts.flatMap((cast) =>
      cast.characterCasts.map(({ character }) => {
        const voice = voiceName(cast.fullName);
        const role = artistText(character.fullName);
        if (!voice || !role) return { name: "", aliases: [] };
        return character.member?.series?.id === MUSICAL_SERIES
          ? { name: `${voice}（${role}役）`, aliases: [voice, role] }
          : { name: role, aliases: [voice] };
      }),
    ),
  );
}

interface SongList {
  paginatorInfo: { currentPage: number; hasMorePages: boolean; total: number };
  data: { id: string; name: string }[];
}

/**
 * 从 Next.js 页面里取出服务端嵌入的 GraphQL 结果（self.__next_f.push 的流式数据）
 * @param key data 下的字段，如 song、songs
 * @returns 该字段；页面里没有时返回 null
 */
export function embeddedData<T>(html: string, key: string): T | null {
  const text = [
    ...html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g),
  ]
    .map((match) => JSON.parse('"' + match[1] + '"') as string)
    .join("");
  const start = text.indexOf(`{"type":"next","value":{"data":{"${key}":`);
  if (start < 0) return null;
  // 从起点按括号配对找到这段 JSON 的结尾（跳过字符串里的括号）
  let depth = 0,
    inString = false,
    escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      const value = JSON.parse(text.slice(start, i + 1)) as {
        value: { data: Record<string, T | null> };
      };
      return value.value.data[key] ?? null;
    }
  }
  return null;
}

export const songFromPage = (html: string) =>
  embeddedData<LlSongDetail>(html, "song");

const clean = (value: string | null | undefined) => (value ?? "").trim();

// LL-Fans 把组合成员的 solo 写成「高海千歌 from Aqours」：署名只留成员名，
// 和其他版本的写法一致，artist:高海千歌 才能按完整名字对上
const FROM_GROUP = /\s+from\s+\S.*$/iu;
export const soloName = (name: string) => clean(name.replace(FROM_GROUP, ""));

/**
 * 把 LL-Fans 的歌曲详情整理成目录（纯函数，测试用保存的页面数据）
 */
export function toCatalog(songs: LlSongDetail[]): Catalog {
  const out: ImportSong[] = [];
  const reviews: Review[] = [];
  for (const song of [...songs].sort((a, b) => Number(a.id) - Number(b.id))) {
    const songId = String(song.id);
    const title = clean(song.name);
    if (EXCLUDED.has(songId) || !title) continue;
    // 系列挂在 LoveLive! 下；没有系列的只挂 LoveLive!
    const series = [
      ...new Set(song.series.map((item) => clean(item.name)).filter(Boolean)),
    ];
    const categories = series.length
      ? series.map((name) => ["LoveLive!", name])
      : [["LoveLive!"]];
    const named = song.songVersions.filter((version) =>
      /[^、\s]/u.test(version.artistVariant?.displayName ?? ""),
    );
    const originals = named.filter((version) => version.isOriginal);
    const smallest = named.reduce<(typeof named)[number] | undefined>(
      (first, version) =>
        !first || BigInt(version.id) < BigInt(first.id) ? version : first,
      undefined,
    );
    const chosen = originals.length ? originals : smallest ? [smallest] : [];
    // 按演唱者合并：同名的演唱者（LL-Fans 偶尔给同一阵容两个编号）算一首，
    // 编号用其中最小的；版本名与曲名不同的记作别名
    const byName = new Map<
      string,
      { variant: string; artists: string[]; aliases: Set<string> }
    >();
    for (const version of chosen) {
      const artist = version.artistVariant!;
      // LL-Fans 以顿号分隔具名成员，组合名和人名中的空格保留原样。
      const artists = [
        ...new Set(
          artist.displayName.split("、").map(soloName).filter(Boolean),
        ),
      ];
      const key = artists.join("、");
      const entry = byName.get(key) ?? {
        variant: String(artist.id),
        artists,
        aliases: new Set<string>(),
      };
      if (Number(artist.id) < Number(entry.variant))
        entry.variant = String(artist.id);
      const name = clean(version.name);
      if (name && name !== title) entry.aliases.add(name);
      byName.set(key, entry);
    }
    const byArtist = new Map(
      [...byName.values()].map((entry) => [entry.variant, entry]),
    );
    if (!byArtist.size) {
      reviews.push({
        kind: "no_vocal_version",
        ref: `llfans:song:${songId}`,
        group: `llfans:song:${songId}`,
        title,
        artists: [],
        aliases: [
          ...new Set(
            song.songVersions
              .map((version) => clean(version.name))
              .filter((name) => name && name !== title),
          ),
        ],
        categories,
        note: `${ORIGIN}/data/song/${songId}`,
        detail: `LL-Fans 曲目 ${songId} 没有带演唱者的版本`,
      });
      continue;
    }
    for (const [variant, entry] of [...byArtist].sort(
      (a, b) => Number(a[0]) - Number(b[0]),
    ))
      out.push({
        ref: `llfans:song:${songId}:artist:${variant}`,
        group: `llfans:song:${songId}`,
        title,
        artists: entry.artists,
        aliases: [...entry.aliases],
        categories,
        note: `${ORIGIN}/data/song/${songId}`,
      });
  }
  return { source: "lovelive", songs: out, reviews, failures: [] };
}

/** 曲目列表：第 1 页嵌在 /data/song 页面里，之后的用 /data/song/pages?page=N（JSON） */
async function listSongs(http: Http) {
  const songs: { id: string; name: string }[] = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result =
      page === 1
        ? embeddedData<SongList>(
            await http.text(`${ORIGIN}/data/song`),
            "songs",
          )
        : (
            await http.json<{ data?: { songs?: SongList } }>(
              `${ORIGIN}/data/song/pages?page=${page}`,
            )
          ).data?.songs;
    if (!result || result.paginatorInfo.currentPage !== page)
      throw new Error("LL-Fans 曲目列表格式变了");
    if (total && result.paginatorInfo.total !== total)
      throw new Error("采集过程中 LL-Fans 的歌曲总数变了，请稍后重试");
    total = result.paginatorInfo.total;
    songs.push(...result.data);
    if (!result.paginatorInfo.hasMorePages) break;
    if (!result.data.length) throw new Error("LL-Fans 曲目列表没有结束");
  }
  const unique = [...new Map(songs.map((song) => [song.id, song])).values()];
  if (unique.length !== total)
    throw new Error(
      `LL-Fans 曲目数对不上：读到 ${unique.length}，应有 ${total}`,
    );
  return unique;
}

export const lovelive: Collector = {
  source: "lovelive",
  name: "LoveLive!",
  async collect(http, onProgress, context) {
    const all = await listSongs(http);
    // 已导入过任何一首的曲目不再读页面（导入过的歌以后不再碰）
    const knownRefs = (await context?.known?.("llfans:song:")) ?? new Set();
    const known = new Set([...knownRefs].map((ref) => ref.split(":")[2]));
    const list = all.filter((item) => !known.has(item.id));
    const details: LlSongDetail[] = [];
    const failures: Catalog["failures"][number][] = [];
    let done = 0;
    await eachLimit(list, PARALLEL, async (item, index) => {
      const url = `${ORIGIN}/data/song/${item.id}`;
      if (!EXCLUDED.has(item.id))
        try {
          const song = songFromPage(
            await http.text(url, { cacheDays: DETAIL_CACHE_DAYS }),
          );
          if (!song) throw new Error("页面里没有歌曲数据");
          details[index] = song;
        } catch (error) {
          // 被拦截就整次停下；单页出错记下继续
          if (/被拦截/.test((error as Error).message)) throw error;
          failures[index] = {
            stage: "song",
            url,
            reason: (error as Error).message,
          };
        }
      onProgress({ done: ++done, total: list.length });
    });
    const catalog = toCatalog(details.filter(Boolean));
    const casts = embeddedData<LlCast[]>(
      await http.text(`${ORIGIN}/data/cast`),
      "casts",
    );
    if (!casts) throw new Error("LL-Fans 声优列表格式变了");
    return {
      ...catalog,
      artists: artistsFromCasts(casts),
      // 目录总数 = 已导入的 + 这次的新歌
      total: knownRefs.size + catalog.songs.length,
      failures: failures.filter(Boolean),
    };
  },
};
