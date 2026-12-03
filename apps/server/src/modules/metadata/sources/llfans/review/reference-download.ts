import type {
  ArtistVariant,
  GraphQLResponse,
  SongHeader,
  SongsPage,
} from "@/modules/metadata/sources/llfans/graphql.js";
/**
 * LL-Fans 元数据下载器（不下载音频）。仅使用 Node.js 内置模块。
 * 查询结构依据已公开的实际客户端代码；2026-10-12 已验证当前同源接口。
 * 本脚本不自动判定 cover，也不把多个原唱的成员合并为一个版本。
 * 来源：
 * https://github.com/ouuan/ll-predict/blob/master/workers/src/index.ts
 * 其中 SongListPage、ArtistVariantListContextQuery 查询。
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

import { ENDPOINT } from "@/modules/metadata/sources/llfans/graphql.js";
export const SONG_QUERY = `query SongListPage(
  $filter: SongFilterInput!
  $orderBy: [QuerySongsOrderByOrderByClause!]!
  $page: Int!
  $first: Int!
) {
  songs(filter: $filter, orderBy: $orderBy, first: $first, page: $page) {
    paginatorInfo { currentPage hasMorePages total }
    data { id name seriesIds releasedOn artistVariants { id } }
  }
}`;
export const ARTIST_QUERY = `query ArtistVariantListContextQuery {
  artistVariants { id displayName }
}`;

export async function graphql<T>(
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
  fetchImpl = fetch,
): Promise<GraphQLResponse<T>> {
  const response = await fetchImpl(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ operationName, query, variables }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}。请检查网络或访问权限；遇到 403/429/验证页请停止，不要反复重试。响应片段：${text.slice(0, 240)}`,
    );
  }
  let result: GraphQLResponse<T>;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(
      `接口未返回 JSON，可能是验证页或网关错误：${text.slice(0, 240)}`,
    );
  }
  if (result.errors?.length) {
    throw new Error(
      `GraphQL 错误：${result.errors.map((e) => e.message).join("; ")}`,
    );
  }
  if (!result.data || typeof result.data !== "object")
    throw new Error("响应缺少 data。");
  return result;
}

export function normalizeSongs(
  songs: SongHeader[],
  artistVariants: Pick<ArtistVariant, "id" | "displayName">[],
) {
  if (!Array.isArray(artistVariants))
    throw new Error("响应缺少 artistVariants 数组。");
  const artistsById = new Map(artistVariants.map((a) => [String(a.id), a]));
  const missingIds = new Set<string>();
  const records = songs.map((song) => {
    if (song.id == null || typeof song.name !== "string" || !song.name.trim()) {
      throw new Error("歌曲记录缺少有效的 ID 或名称。");
    }
    const artists = (song.artistVariants ?? []).map((a) => {
      const variantId = String(a.id);
      const name = artistsById.get(variantId)?.displayName;
      if (typeof name !== "string" || !name.trim()) missingIds.add(variantId);
      return { variant_id: variantId, display_name: name ?? null };
    });
    return {
      song_id: String(song.id),
      title: song.name, // 保留原始完整名称，不删除标点、空格或版本后缀。
      series_ids: (song.seriesIds ?? []).map(String),
      released_on: song.releasedOn ?? null,
      artist_variants: artists, // 是不同演唱名义/阵容候选，不能直接视为同一版本的合唱者。
      source_url: `https://ll-fans.jp/data/song/${encodeURIComponent(String(song.id))}`,
    };
  });
  return { records, missingArtistVariantIds: [...missingIds] };
}

function parseOptions(args: readonly string[]) {
  const opts = {
    probe: false,
    out: null as string | null,
    first: 100,
    series: ["1", "2", "3", "4", "5", "6", "7", "8"],
  };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--probe") {
      opts.probe = true;
      continue;
    }
    if (!["--out", "--page-size", "--series"].includes(key))
      throw new Error(`未知参数：${key}`);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`${key} 缺少值。`);
    if (key === "--out") opts.out = value;
    if (key === "--page-size") opts.first = Number(value);
    if (key === "--series")
      opts.series = [...new Set(value.split(",").map((s) => s.trim()))];
  }
  if (!Number.isInteger(opts.first) || opts.first < 1 || opts.first > 100)
    throw new Error("page-size 须在 1—100 之间。");
  if (!opts.series.length || opts.series.some((s) => !/^[1-8]$/.test(s)))
    throw new Error("series 仅接受 1—8，以逗号分隔。");
  return opts;
}
type Options = ReturnType<typeof parseOptions>;
type Save = (name: string, data: unknown) => Promise<void>;
type Manifest = {
  download_complete: boolean;
  error?: string;
  error_cause?: string | null;
} & Record<string, unknown>;
function initialManifest(opts: Options): Manifest {
  return {
    endpoint: ENDPOINT,
    started_at: new Date().toISOString(),
    series_ids: opts.series,
    probe_only: opts.probe,
    download_complete: false,
    artist_names_complete: false,
    cleaning: {
      covers_removed: false,
      largest_original_version_selected: false,
    },
    notice: "这是原始元数据导出，不是已完成原唱筛选和版本归并的最终曲库。",
  };
}
async function readReviewPage(page: number, opts: Options, save: Save) {
  const response = await graphql<SongsPage<SongHeader>>(
    "SongListPage",
    SONG_QUERY,
    {
      filter: { search: "", seriesIds: opts.series },
      orderBy: [
        { column: "SORT_RELEASED_ON", order: "ASC" },
        { column: "ID", order: "ASC" },
      ],
      page,
      first: opts.probe ? 2 : opts.first,
    },
  );
  await save(`songs.page-${String(page).padStart(4, "0")}.raw.json`, response);
  const { data: songs, paginatorInfo: info } = response.data.songs ?? {};
  if (
    !Array.isArray(songs) ||
    !info ||
    typeof info.hasMorePages !== "boolean" ||
    !Number.isInteger(info.total)
  ) {
    throw new Error("歌曲或分页响应格式不符合预期，已保存原始响应。");
  }
  if (Number(info.currentPage) !== page)
    throw new Error("返回页码与请求不一致，停止以免重复循环。");
  return { songs, info };
}
async function collectHeaders(opts: Options, save: Save) {
  const all: SongHeader[] = [];
  const seen = new Set<string>();
  let firstTotal;
  let lastTotal: number | undefined;
  for (let page = 1; page <= 10000; page++) {
    const { songs, info } = await readReviewPage(page, opts, save);
    firstTotal ??= info.total;
    lastTotal = info.total;
    if (info.total !== firstTotal)
      throw new Error(
        "下载期间总条数发生变化；本次不标记完整，请稍后重新导出。",
      );
    for (const song of songs) {
      const id = String(song.id);
      if (seen.has(id))
        throw new Error(`分页出现重复歌曲 ID ${id}，本次不标记完整。`);
      if (!(song.seriesIds ?? []).some((s) => opts.series.includes(String(s))))
        throw new Error(`歌曲 ${id} 不符合系列筛选。`);
      seen.add(id);
      all.push(song);
    }
    console.log(
      `第 ${page} 页：${songs.length} 条；累计 ${all.length}/${info.total}`,
    );
    if (opts.probe || !info.hasMorePages) break;
    if (!songs.length || page === 10000) throw new Error("分页未正常结束。");
    await new Promise((r) => setTimeout(r, 1000)); // 保守限速；不是站方公布的请求配额。
  }
  return { all, lastTotal };
}
async function writeSongExport(
  opts: Options,
  save: Save,
  manifest: Manifest,
  all: SongHeader[],
  lastTotal: number | undefined,
  artists: Pick<ArtistVariant, "id" | "displayName">[],
) {
  const normalized = normalizeSongs(all, artists);
  await save("songs.raw.json", all);
  await save("songs.metadata.json", normalized.records);
  const nameMissingSongs = normalized.records.filter(
    (r) =>
      !r.artist_variants.length ||
      r.artist_variants.some((a) => !a.display_name),
  );
  Object.assign(manifest, {
    finished_at: new Date().toISOString(),
    fetched_song_count: all.length,
    api_total: lastTotal,
    download_complete: !opts.probe && all.length === lastTotal,
    artist_names_complete: nameMissingSongs.length === 0,
    missing_artist_variant_ids: normalized.missingArtistVariantIds,
    songs_without_complete_artist_names: nameMissingSongs.map((s) => s.song_id),
  });
  if (!opts.probe && all.length !== lastTotal)
    throw new Error("累计歌曲数与 API total 不一致，不可视为完整导出。");
  return nameMissingSongs.length;
}
export async function main(args: readonly string[]) {
  if (args.includes("--help")) {
    console.log(
      "使用：node llfans_download.mjs [--probe] [--out 目录] [--page-size 100] [--series 1,2,3,4,5,6,7,8]",
    );
    console.log(
      "--probe 只取两首测试；不加此参数则按 hasMorePages 下载所有分页。",
    );
    return;
  }
  const opts = parseOptions(args);
  const out = resolve(
    opts.out ??
      `llfans_${opts.probe ? "probe_" : ""}${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length)
    throw new Error(`输出目录非空，停止以避免覆盖：${out}`);
  const save = (name: string, data: unknown) =>
    writeFile(join(out, name), JSON.stringify(data, null, 2) + "\n", "utf8");
  const manifest = initialManifest(opts);
  await save("manifest.json", manifest);
  try {
    const artistResponse = await graphql<{
      artistVariants: Pick<ArtistVariant, "id" | "displayName">[];
    }>("ArtistVariantListContextQuery", ARTIST_QUERY, {});
    await save("artist_variants.raw.json", artistResponse);
    const { all, lastTotal } = await collectHeaders(opts, save);
    const missingNames = await writeSongExport(
      opts,
      save,
      manifest,
      all,
      lastTotal,
      artistResponse.data.artistVariants,
    );
    await save("manifest.json", manifest);
    console.log(`已写入：${out}`);
    console.log("注意：未自动删除翻唱，未自动选择人数最多的原唱版本。");
    if (missingNames)
      console.warn(
        `有 ${missingNames} 首演唱名义不完整，请查看 manifest.json。`,
      );
  } catch (error) {
    manifest.download_complete = false;
    manifest.error = error instanceof Error ? error.message : String(error);
    manifest.error_cause =
      (error as { cause?: { message?: string } } | null)?.cause?.message ??
      null;
    await save("manifest.json", manifest);
    throw error;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    if (error.cause) console.error(error.cause.message ?? error.cause);
    process.exitCode = 1;
  });
}
