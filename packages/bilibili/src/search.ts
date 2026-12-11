import type {
  BilibiliError,
  BilibiliPart,
  BilibiliResult,
  BilibiliVideo,
  SearchIo,
  SearchQuery,
  SearchResult,
  SearchStorage,
  UpstreamEnvelope,
} from "./model.js";
import type { BilibiliRequestPolicy } from "./request-policy.js";
import type { BilibiliGateway } from "./gateway.js";

export interface SearchRuntime {
  searchPolicy: BilibiliRequestPolicy;
  searchStorage: SearchStorage;
  gateway: BilibiliGateway;
}
interface SearchRow {
  bvid: string;
  title?: string;
  tag?: string;
  author?: string;
  mid?: number | string;
  play?: number | string;
  favorites?: number | string;
  pic?: string;
  pubdate?: number | string;
  duration?: number | string;
}
interface SearchPageWire {
  result?: SearchRow[];
  numPages?: number;
  numResults?: number;
}
interface SearchCheckpoint {
  modifier: number;
  page: number;
  rows: SearchRow[];
}
import { jsonResult } from "./result.js";
import {
  searchCandidateGate,
  songSearchVariants,
} from "@atlas/shared/rules/search-rules";
import { calculateVideoWeight, applyVideoWeight } from "./video-weight.js";
import { readSearchPage } from "./search-results.js";
import { readVideoDetails } from "./video-details.js";
import { planSourceImport } from "@atlas/shared/rules/new-resource-rules";

function normalizeUploaderId(value: unknown) {
  const text = String(value ?? "").trim();
  return /^[1-9][0-9]*$/.test(text) ? text : null;
}

const searchUrl = "https://api.bilibili.com/x/web-interface/search/type";
const SEARCH_MODIFIERS = [
  "纯k投屏",
  "ニコカラ",
  "カラオケ",
  "ビリカラ",
  "卡拉OK字幕",
];
// 快速搜索：交互式查找时只用最常见的两个后缀，各取第 1 页，不读视频详情
const QUICK_MODIFIERS = ["纯k投屏", "ニコカラ"];

const json = <T>(body: T, status = 200, headers: Record<string, string> = {}) =>
  jsonResult(body, status, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });

function stripHtml(value: unknown = "") {
  return String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function normalize(value: unknown = "") {
  return stripHtml(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s_]+/gu, "");
}

function formatDuration(value: unknown) {
  if (typeof value === "string" && value.includes(":")) return value;
  const total = Math.max(0, Number(value) || 0),
    minutes = Math.floor(total / 60),
    seconds = Math.floor(total % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

async function searchPage(
  keyword: string,
  order: string,
  page: number,
  signal: AbortSignal | undefined,
  gateway: BilibiliGateway,
) {
  const query = new URLSearchParams({
    search_type: "video",
    keyword,
    order,
    page: String(page),
    page_size: "20",
  });
  const started = Date.now();
  try {
    const body = await gateway.get<UpstreamEnvelope<SearchPageWire>>(
      searchUrl + "?" + query,
      { label: "搜索", signal },
    );
    const result = readSearchPage(body.data, page);
    console.info(
      "Search page:",
      JSON.stringify({
        keyword,
        page,
        rows: result.rows.length,
        elapsedMs: Date.now() - started,
      }),
    );
    return Object.assign(result.rows, {
      searchPageFinished: result.finished,
    });
  } catch (cause) {
    const error = cause as BilibiliError;
    console.warn(
      "Search request:",
      JSON.stringify({
        keyword,
        page,
        httpStatus: error.httpStatus,
        upstreamCode: error.upstreamCode,
        hasVoucher: error.hasVoucher,
        message: error.message,
      }),
    );
    throw error;
  }
}

async function enrichCandidates<T, U>(
  items: readonly T[],
  enrich: (item: T) => Promise<U>,
) {
  const results = new Array<U>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await enrich(items[index]);
      }
    }),
  );
  return results;
}

async function searchBilibili(
  keyword: string,
  signal: AbortSignal | undefined,
  { searchStorage, gateway }: SearchRuntime,
  quick = false,
) {
  const modifiers = quick ? QUICK_MODIFIERS : SEARCH_MODIFIERS;
  const lastPage = quick ? 1 : 5;
  const checkpointKey = "pages-v7-attribution:" + keyword;
  const checkpoint = (quick
    ? undefined
    : ((await searchStorage.get(checkpointKey)) as
        SearchCheckpoint | undefined)) || { modifier: 0, page: 1, rows: [] };
  const found = new Map(checkpoint.rows.map((row) => [row.bvid, row]));
  const collect = async (order: string) => {
    for (let index = checkpoint.modifier; index < modifiers.length; index++) {
      const modifier = modifiers[index];
      for (
        let page = index === checkpoint.modifier ? checkpoint.page : 1;
        page <= lastPage;
        page++
      ) {
        const rows = await searchPage(
          `${keyword} ${modifier}`,
          order,
          page,
          signal,
          gateway,
        );
        for (const row of rows)
          if (row?.bvid && !found.has(row.bvid)) found.set(row.bvid, row);
        const finished = rows.searchPageFinished || page === lastPage;
        if (!quick)
          await searchStorage.put(checkpointKey, {
            modifier: finished ? index + 1 : index,
            page: finished ? 1 : page + 1,
            rows: [...found.values()],
          });
        if (finished) break;
      }
    }
  };
  const accepted = () =>
    [...found.values()].filter((row) =>
      searchCandidateGate(stripHtml(row.title), stripHtml(row.tag), keyword),
    );
  await collect("stow");
  const now = Date.now() / 1000,
    ranked = accepted()
      .map((row) => {
        const title = stripHtml(row.title),
          tag = stripHtml(row.tag);
        const play = Number(row.play) || 0,
          favorites = Number(row.favorites) || 0,
          videoWeight = calculateVideoWeight(play, favorites, row.pubdate, now);
        return {
          bvid: row.bvid,
          title,
          author: row.author || "",
          uploaderId: normalizeUploaderId(row.mid),
          duration: formatDuration(row.duration),
          play,
          favorites,
          pic: String(row.pic || "").replace(/^\/\//, "https://"),
          tag,
          publishedDate: Number(row.pubdate) || null,
          videoWeight: Number(videoWeight.toFixed(2)),
          matchedModifiers: SEARCH_MODIFIERS.filter((modifier) =>
            normalize(`${title} ${tag}`).includes(normalize(modifier)),
          ),
          url: `https://www.bilibili.com/video/${row.bvid}/`,
        };
      })
      .sort(
        (a, b) => b.videoWeight - a.videoWeight || b.favorites - a.favorites,
      );
  if (quick) return ranked.map((item) => applyVideoWeight(item, now));
  // At most 20 extra collection detail requests per keyword; ordinary title
  // candidates keep their existing coverage. No extra search query or sort.
  let collections = 0;
  const bounded = ranked.filter(
    (item) =>
      searchCandidateGate(item.title, item.tag, keyword) !== "collection" ||
      ++collections <= 20,
  );
  const expanded = await enrichCandidates(bounded, (item) =>
    enrichSearchCandidate(item, signal, searchStorage, gateway),
  );
  if (expanded.every((item) => item.metadataComplete !== false))
    await searchStorage.delete(checkpointKey);
  // An unrelated collection must not make handleSearch stop before trying the
  // next existing spelling variant. Reuse attribution parsing for this gate.
  const relevant = expanded.filter(
    (item) =>
      item.metadataComplete === false ||
      searchCandidateGate(item.title, item.tag, keyword) !== "collection" ||
      planSourceImport([{ id: "search-target", title: keyword }], item).some(
        (entry) => entry.trackId === "search-target",
      ),
  );
  return relevant
    .map((item) => applyVideoWeight(item, now))
    .sort((a, b) => b.videoWeight - a.videoWeight);
}

async function enrichSearchCandidate(
  item: BilibiliVideo,
  signal: AbortSignal | undefined,
  searchStorage: SearchStorage,
  gateway: BilibiliGateway,
): Promise<BilibiliVideo> {
  signal?.throwIfAborted();
  const key = "video-metadata-v1:" + item.bvid;
  try {
    const cached = (await searchStorage.get(key)) as
      { expires: number; metadata: Partial<BilibiliVideo> } | undefined;
    if (
      cached &&
      cached.expires > Date.now() &&
      completeVideoDirectory(cached.metadata?.parts)
    )
      return { ...item, ...cached.metadata, metadataComplete: true };
    // 补详情不排队：并发 4 条，和搜索页共用访客会话。
    const view = await readVideoDetails(gateway, item.bvid, {
      signal,
      limited: false,
    });
    const pages = Array.isArray(view.data?.pages) ? view.data.pages : [];
    if (
      !completeVideoDirectory(pages) ||
      (Number(view.data?.videos) > 0 &&
        Number(view.data?.videos) !== pages.length)
    )
      throw Error("视频分P目录不完整");
    const metadata = {
      metadataComplete: true,
      description: stripHtml(view.data?.desc || ""),
      uploaderId: normalizeUploaderId(view.data?.owner?.mid) || item.uploaderId,
      parts: pages.map((page) => ({
        page: Number(page.page),
        cid: Number(page.cid) || undefined,
        part: stripHtml(page.part || ""),
        duration: formatDuration(page.duration),
      })),
    };
    if (pages.length && pages.every((page) => Number(page.duration) > 0))
      await searchStorage.put(key, { expires: Date.now() + 1800000, metadata });
    return { ...item, ...metadata };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      ...item,
      metadataComplete: false,
      metadataError: (error as Error).message,
      parts: [],
    };
  }
}

function completeVideoDirectory(parts: readonly BilibiliPart[] | undefined) {
  return (
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.every((p, i) => Number(p.page) === i + 1)
  );
}

export function searchCacheKey(url: URL) {
  const key = new URL(url);
  key.searchParams.set("_cache", "search-adaptive-v7-attribution");
  key.searchParams.delete("refresh");
  return key.href;
}

async function handleSearch(
  {
    keyword: input,
    refresh = false,
    quick = false,
    cacheKey,
    signal = new AbortController().signal,
  }: SearchQuery,
  io: SearchIo,
  runtime: SearchRuntime,
): Promise<BilibiliResult<SearchResult>> {
  const { searchPolicy, searchStorage } = runtime;
  const started = Date.now();
  signal.throwIfAborted();
  const keyword = (input || "").trim();
  if (keyword.length < 1 || keyword.length > 80)
    return json({ success: false, message: "歌曲名称须为 1–80 个字符" }, 400);
  const cache = io.cache,
    key = cacheKey ?? "queue:" + input;
  const cached = refresh ? null : await cache.match(key);
  if (cached) {
    console.info(
      "Search cache:",
      JSON.stringify({
        keyword,
        source: "memory",
        elapsedMs: Date.now() - started,
      }),
    );
    return json({
      ...cached,
      items: (cached.items || [])
        .map((item) => applyVideoWeight(item))
        .sort((a, b) => b.videoWeight - a.videoWeight),
    });
  }
  const persistentKey =
    (quick ? "quick-result-v1:" : "result-v7-attribution:") + keyword;
  const persistent = refresh
    ? null
    : ((await searchStorage.get(persistentKey)) as
        { expires: number; body: SearchResult } | undefined);
  if (persistent && persistent.expires > Date.now()) {
    console.info(
      "Search cache:",
      JSON.stringify({
        keyword,
        source: "persistent",
        elapsedMs: Date.now() - started,
      }),
    );
    return json(
      {
        ...persistent.body,
        items: (persistent.body.items || [])
          .map((item) => applyVideoWeight(item))
          .sort((a, b) => b.videoWeight - a.videoWeight),
      },
      200,
    );
  }
  const respond = (items: BilibiliVideo[], source: string, maxAge: number) => {
    signal.throwIfAborted();
    const failedBvids = items
      .filter((item) => item.metadataComplete === false)
      .map((item) => item.bvid);
    if (failedBvids.length)
      return json({
        success: true,
        keyword,
        items,
        source,
        incomplete: true,
        failedBvids,
      });
    console.info(
      "Search summary:",
      JSON.stringify({
        keyword,
        success: true,
        items: items.length,
        elapsedMs: Date.now() - started,
        source,
      }),
    );
    const response = json({ success: true, keyword, items, source }, 200, {
      "Cache-Control": `public, max-age=${maxAge}`,
    });
    io.waitUntil(
      searchStorage.put(persistentKey, {
        body: { success: true, keyword, items, source },
        expires: Date.now() + maxAge * 1000,
      }),
    );
    io.waitUntil(cache.put(key, response));
    return response;
  };
  try {
    for (const variant of songSearchVariants(keyword)) {
      const items = await searchBilibili(variant, signal, runtime, quick);
      if (items.length) return respond(items, "bilibili", 1800);
    }
    return respond([], "bilibili", 1800);
  } catch (cause) {
    const error = cause as BilibiliError;
    signal.throwIfAborted();
    console.warn(
      "Bilibili search failed:",
      JSON.stringify({
        keyword,
        elapsedMs: Date.now() - started,
        message: error?.message,
        searchRejected: !!error.searchRejected,
      }),
    );
    return json(
      {
        success: false,
        message: "主搜索失败：" + (error?.message || "服务不可用"),
        searchRejected: !!error.searchRejected,
        searchStrategy: searchPolicy.snapshot(searchUrl),
      },
      502,
    );
  }
}

export function createSearch(runtime: SearchRuntime) {
  return (input: SearchQuery, io: SearchIo) => handleSearch(input, io, runtime);
}
