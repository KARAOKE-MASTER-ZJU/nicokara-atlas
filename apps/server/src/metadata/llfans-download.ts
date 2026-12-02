import type {
  ArtistDictionary,
  DownloadReport,
  SourceSong,
  SongsPage,
} from "./llfans/types.js";
import { writeFile, mkdir } from "node:fs/promises";
import { request, root } from "./llfans/client.js";
import { SONG_QUERY } from "./llfans/reference-download.js";
import { ENDPOINT } from "./llfans/endpoint.js";
const versions = `songVersions { id name subtitleString artistVariantId isOriginal discTracks { id disc { id discographyVersion { id name discography { id name releasedAt } } } } }`;
const songQuery = SONG_QUERY.replace(
  "artistVariants { id }",
  `artistVariants { id } ${versions}`,
);
const artistQuery = `query { artistVariants { id displayName artistConfigurationCastSet { id name note characterCasts { id title characterId cast { id fullName } } artistConfiguration { id name note characters { id fullName member { id } } supportingCasts { id fullName } artist { id name } } } } seriesList { id name } }`;
const save = async (name: string, data: unknown) =>
  writeFile(`${root}/${name}.json`, JSON.stringify(data, null, 2) + "\n");

export async function main(args: readonly string[]) {
  await mkdir(root, { recursive: true });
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
      args.includes("--refresh"),
    );
    if (artists.errors) throw Error(JSON.stringify(artists.errors));
    await save("artists.raw", artists);
    const songs: SourceSong[] = [],
      seen = new Set();
    let total: number | undefined;
    for (let page = 1; page <= 10000; page++) {
      const result = await request<SongsPage>(
        `songs-page-${page}`,
        songQuery,
        {
          filter: { search: "", seriesIds: report.seriesIds },
          orderBy: [{ column: "ID", order: "ASC" }],
          page,
          first: 100,
        },
        args.includes("--refresh"),
      );
      if (result.errors) throw Error(JSON.stringify(result.errors));
      const { data, paginatorInfo: info } = result.data.songs;
      if (
        !Array.isArray(data) ||
        typeof info.hasMorePages !== "boolean" ||
        !Number.isInteger(info.total) ||
        info.currentPage !== page
      )
        throw Error("Invalid paginator");
      total ??= info.total;
      if (total !== info.total) throw Error("Total changed during collection");
      for (const s of data) {
        if (seen.has(s.id)) throw Error(`Duplicate song ${s.id}`);
        if (!s.seriesIds.some((id) => report.seriesIds.includes(String(id))))
          throw Error("Series mismatch");
        seen.add(s.id);
        songs.push(s);
      }
      report.pages.push({ ...info, count: data.length });
      report.fetchedSongs = songs.length;
      report.apiTotal = total;
      await save("songs.raw", songs);
      await save("download-report", report);
      console.log(`Page ${page}: ${songs.length}/${total}`);
      if (!info.hasMorePages) {
        if (songs.length !== total) throw Error("Total mismatch");
        report.downloadComplete = true;
        break;
      }
      if (!data.length || page === 10000)
        throw Error("Pagination did not finish");
    }
    report.fetchedVersions = songs.reduce(
      (n, s) => n + s.songVersions.length,
      0,
    );
  } catch (e) {
    report.error = (e as Error).message;
    process.exitCode = 1;
    console.error(report.error);
  }
  report.finishedAt = new Date().toISOString();
  await save("download-report", report);
}

if (import.meta.main) await main(process.argv.slice(2));
