import { mkdir, writeFile } from "node:fs/promises";
import {
  request,
  snapshotDirectory as root,
  ENDPOINT,
  songQuery,
  artistQuery,
} from "./graphql.js";
import type {
  ArtistDictionary,
  SourceSong,
  SourceId,
  SongsPage,
  PageInfo,
} from "./graphql.js";
// LL-Fans 全量分页下载执行报告
export interface DownloadReport {
  startedAt: string;
  endpoint: string;
  seriesIds: string[];
  downloadComplete: boolean;
  pages: (PageInfo & { count: number })[];
  fetchedSongs: number;
  apiTotal?: number;
  fetchedVersions?: number;
  finishedAt?: string;
  error?: string;
}

const save = async (name: string, data: unknown) =>
  writeFile(`${root}/${name}.json`, JSON.stringify(data, null, 2) + "\n");

// 分页防死循环上限
const lastAllowedPage = 10000;

/**
 * 拉取指定页码的 LL-Fans 歌曲列表并校验分页器一致性
 * @param page 页码（从 1 开始）
 * @param seriesIds 目标系列 ID 列表
 * @param refresh 是否跳过本地缓存强制刷新
 * @returns 当前页歌曲列表与分页元信息
 */
async function readPage(page: number, seriesIds: string[], refresh: boolean) {
  const result = await request<SongsPage>(
    `songs-page-${page}`,
    songQuery,
    {
      filter: { search: "", seriesIds },
      orderBy: [{ column: "ID", order: "ASC" }],
      page,
      first: 100,
    },
    refresh,
  );
  if (result.errors) throw Error(JSON.stringify(result.errors));
  const { data, paginatorInfo } = result.data.songs;
  if (
    !Array.isArray(data) ||
    typeof paginatorInfo.hasMorePages !== "boolean" ||
    !Number.isInteger(paginatorInfo.total) ||
    paginatorInfo.currentPage !== page
  )
    throw Error("Invalid paginator");
  return { data, paginatorInfo };
}

/**
 * 校验单页歌曲无重复 ID 且归属目标系列后追加到总列表
 * @param songs 已累积的歌曲列表
 * @param seen 已见过的歌曲 ID 集合
 * @param page 当前页歌曲数据
 * @param series 允许的系列 ID 列表
 */
function appendPage(
  songs: SourceSong[],
  seen: Set<SourceId>,
  page: SourceSong[],
  series: string[],
) {
  for (const song of page) {
    if (seen.has(song.id)) throw Error(`Duplicate song ${song.id}`);
    if (!song.seriesIds.some((id) => series.includes(String(id))))
      throw Error("Series mismatch");
    seen.add(song.id);
    songs.push(song);
  }
}

/**
 * 逐页抓取全部 LL-Fans 歌曲并实时落盘断点快照，同时校验总数未在抓取期间漂移
 * @param report 下载进度与结果报告（会被原地更新）
 * @param refresh 是否强制绕过缓存
 */
async function downloadSongs(report: DownloadReport, refresh: boolean) {
  const songs: SourceSong[] = [];
  const seen = new Set<SourceId>();
  for (let page = 1; page <= lastAllowedPage; page++) {
    const { data, paginatorInfo } = await readPage(
      page,
      report.seriesIds,
      refresh,
    );
    // 抓取过程中若上游总数变动则中止，避免跨页漏歌或错位
    if (
      report.apiTotal !== undefined &&
      report.apiTotal !== paginatorInfo.total
    )
      throw Error("Total changed during collection");
    appendPage(songs, seen, data, report.seriesIds);
    report.pages.push({ ...paginatorInfo, count: data.length });
    report.fetchedSongs = songs.length;
    report.apiTotal = paginatorInfo.total;
    // 每完成一页即落盘一次，方便中断后检查最后完整状态
    await save("songs.raw", songs);
    await save("download-report", report);
    console.log(`Page ${page}: ${songs.length}/${report.apiTotal}`);
    if (!paginatorInfo.hasMorePages) {
      if (songs.length !== report.apiTotal) throw Error("Total mismatch");
      report.downloadComplete = true;
      report.fetchedVersions = songs.reduce(
        (count, song) => count + song.songVersions.length,
        0,
      );
      return;
    }
    if (!data.length || page === lastAllowedPage)
      throw Error("Pagination did not finish");
  }
}

/**
 * CLI 入口：先下载艺人/系列字典，再分页拉取全部 LL-Fans 歌曲快照并写出下载报告
 * @param args 命令行参数（支持 --refresh 强制刷新）
 */
export async function main(args: readonly string[]) {
  await mkdir(root, { recursive: true });
  const refresh = args.includes("--refresh");
  const report: DownloadReport = {
    startedAt: new Date().toISOString(),
    endpoint: ENDPOINT,
    seriesIds: ["1", "2", "3", "4", "5", "6", "7", "8"],
    downloadComplete: false,
    pages: [],
    fetchedSongs: 0,
  };
  try {
    // 先拉取艺人变体与系列字典，再全量分页拉取歌曲列表
    const artists = await request<ArtistDictionary>(
      "artists",
      artistQuery,
      {},
      refresh,
    );
    if (artists.errors) throw Error(JSON.stringify(artists.errors));
    await save("artists.raw", artists);
    await downloadSongs(report, refresh);
  } catch (error) {
    report.error = (error as Error).message;
    process.exitCode = 1;
    console.error(report.error);
  }
  report.finishedAt = new Date().toISOString();
  await save("download-report", report);
}

if (import.meta.main) await main(process.argv.slice(2));
