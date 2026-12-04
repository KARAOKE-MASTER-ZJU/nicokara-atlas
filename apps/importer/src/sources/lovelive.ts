import type { Catalog, Collector, Http, ImportSong, Review } from "../model.ts";

/**
 * LoveLive!：LL-Fans（https://ll-fans.jp）。
 * 2026-12 起它不再公开 GraphQL 接口：曲目列表第 1 页嵌在 /data/song 页面里，之后用 /data/song/pages?page=N（JSON，每页 20 首），
 * 每首歌的系列与各版本演唱者从歌曲页面里嵌入的数据读取（页面在本地缓存 30 天）。
 *
 * 一首歌 = 一首曲目的一个演唱者（artistVariant）：同一演唱者的多个版本（TV size 等）算一首，
 * 不同演唱者（原唱组合、个人 Mix、其他组合）各算一首，用同曲组关联。纯伴奏（没有演唱者）不收
 */

const ORIGIN = "https://ll-fans.jp";
const MAX_PAGES = 500;
const DETAIL_CACHE_DAYS = 30;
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
    artistVariant: { id: string; displayName: string } | null;
  }[];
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
    const tags = [
      { name: "LoveLive!", kind: "series" as const },
      ...song.series
        .map((series) => clean(series.name))
        .filter(Boolean)
        .map((name) => ({ name, kind: "series" as const })),
    ];
    // 按演唱者分组：同一演唱者的版本合成一首，版本名与曲名不同的记作别名
    const byArtist = new Map<string, { name: string; aliases: Set<string> }>();
    for (const version of song.songVersions) {
      const artist = version.artistVariant;
      if (!artist || !clean(artist.displayName)) continue;
      const entry = byArtist.get(String(artist.id)) ?? {
        name: clean(artist.displayName),
        aliases: new Set<string>(),
      };
      const name = clean(version.name);
      if (name && name !== title) entry.aliases.add(name);
      byArtist.set(String(artist.id), entry);
    }
    if (!byArtist.size) {
      reviews.push({
        kind: "no_vocal_version",
        title,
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
        artist: entry.name,
        aliases: [...entry.aliases],
        tags,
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
  async collect(http, onProgress) {
    const list = await listSongs(http);
    const details: LlSongDetail[] = [];
    const failures: Catalog["failures"] = [];
    for (const [index, item] of list.entries()) {
      if (EXCLUDED.has(item.id)) continue;
      const url = `${ORIGIN}/data/song/${item.id}`;
      try {
        const song = songFromPage(
          await http.text(url, { cacheDays: DETAIL_CACHE_DAYS }),
        );
        if (!song) throw new Error("页面里没有歌曲数据");
        details.push(song);
      } catch (error) {
        // 被拦截就整次停下；单页出错记下继续
        if (/被拦截/.test((error as Error).message)) throw error;
        failures.push({ stage: "song", url, reason: (error as Error).message });
      }
      onProgress({ done: index + 1, total: list.length });
    }
    const catalog = toCatalog(details);
    return { ...catalog, failures };
  },
};
