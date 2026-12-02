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

const lastAllowedPage = 10000;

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

async function downloadSongs(report: DownloadReport, refresh: boolean) {
  const songs: SourceSong[] = [];
  const seen = new Set<SourceId>();
  for (let page = 1; page <= lastAllowedPage; page++) {
    const { data, paginatorInfo } = await readPage(
      page,
      report.seriesIds,
      refresh,
    );
    if (
      report.apiTotal !== undefined &&
      report.apiTotal !== paginatorInfo.total
    )
      throw Error("Total changed during collection");
    appendPage(songs, seen, data, report.seriesIds);
    report.pages.push({ ...paginatorInfo, count: data.length });
    report.fetchedSongs = songs.length;
    report.apiTotal = paginatorInfo.total;
    // An interrupted run leaves its last complete page available for inspection.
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
