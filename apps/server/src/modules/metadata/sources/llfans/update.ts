import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Pool } from "pg";
import { sourceTrack } from "@atlas/shared/rules/import-review";
import { createPool, transaction } from "../../../../infra/db/database.js";
import {
  metadataEntrypoint,
  resolveRuntimePaths,
} from "../../../../runtime-paths.js";
import { importMetadata } from "../../../../domains/metadata/metadata.js";
import { readLibraryData } from "../../../library/repository.js";
import { hasSourceId } from "../../reconcile/merge.js";
import { bindSources } from "../../reconcile/references.js";
import type {
  ArtistDictionary,
  GraphQLResponse,
  SourceSong,
} from "./graphql.js";
import type { DownloadReport } from "./download.js";
import { selectLlFans } from "./selection.js";
import { importLlFansLibrary } from "./library.js";

type Selection = ReturnType<typeof selectLlFans>;
interface UpdateReport {
  startedAt: string;
  status: string;
  rule: string;
  finishedAt?: string;
  elapsedSeconds?: number;
  error?: string;
  apiTotal?: number;
  fetchedSongs?: number;
  fetchedVersions?: number;
  selectedSongs?: number;
  libraryImport?: Awaited<ReturnType<typeof importLlFansLibrary>>;
  metadataImport?: Awaited<ReturnType<typeof importMetadata>>;
  reviews?: Selection["reviews"];
}

function downloadFresh(root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [metadataEntrypoint("llfans-download"), "--refresh"],
      {
        stdio: "inherit",
        env: { ...process.env, LLFANS_OUT: root },
      },
    );
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error("Download failed (" + code + "); online library unchanged"),
        );
    });
  });
}

async function readSelection(root: string) {
  const read = async <T>(name: string): Promise<T> =>
    JSON.parse(await readFile(join(root, name + ".json"), "utf8"));
  const download = await read<DownloadReport & { finishedAt: string }>(
    "download-report",
  );
  const songs = await read<SourceSong[]>("songs.raw");
  const dictionary =
    await read<GraphQLResponse<ArtistDictionary>>("artists.raw");
  if (!download.downloadComplete || songs.length !== download.apiTotal)
    throw Error("Incomplete pagination; database unchanged");
  const selection = selectLlFans(songs, dictionary.data, download.finishedAt);
  if (!selection.selected.length)
    throw Error("No named vocal versions; database unchanged");
  return { download, selection, fetchedSongs: songs.length };
}

async function importSelection(
  pool: Pool,
  selection: Selection,
  run: UpdateReport,
) {
  return transaction(pool, async (client) => {
    // Read the previous source values before replacing provenance. They distinguish
    // user edits from upstream changes. Commit the library and its links together.
    run.libraryImport = await importLlFansLibrary(client, selection.selected);
    run.metadataImport = await importMetadata(pool, selection.catalog, client);
    const library = await readLibraryData(client);
    if (!library) throw new Error("Missing production library");
    for (const song of selection.selected) {
      const trackId = "llfans:track:" + song.song_id;
      const versionId = "llfans:selected:" + song.song_id;
      const track = sourceTrack(library, trackId);
      const version = library.versions.find((item) =>
        hasSourceId(item, versionId),
      );
      await bindSources(client, [
        { sourceId: trackId, libraryId: track?.id ?? null },
        {
          sourceId: "llfans:version:" + song.version_id,
          libraryId: version?.id ?? null,
        },
      ]);
    }
  });
}

export async function main(args: readonly string[]) {
  void args;
  const root = process.env.LLFANS_OUT || "outputs/llfans";
  const start = performance.now();
  await mkdir(root, { recursive: true });
  const pool = createPool();
  const lock = await pool.connect();
  const run: UpdateReport = {
    startedAt: new Date().toISOString(),
    status: "running",
    rule: "user_requested_smallest_version_id",
  };
  const write = (name: string, value: unknown) =>
    writeFile(
      join(root, name + ".json"),
      JSON.stringify(value, null, 2) + "\n",
    );
  try {
    const { rows } = await lock.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(73311,8) AS locked",
    );
    if (!rows[0].locked) throw Error("LL-Fans updater already running");
    await write("latest-run", run);
    await downloadFresh(root);
    const { download, selection, fetchedSongs } = await readSelection(root);
    await write("songs-selected-by-id", selection.selected);
    await write("catalog-by-id", selection.catalog);
    await pool.query(
      await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
    );
    await importSelection(pool, selection, run);
    Object.assign(run, {
      apiTotal: download.apiTotal,
      fetchedSongs,
      fetchedVersions: download.fetchedVersions,
      selectedSongs: selection.selected.length,
      reviews: selection.reviews,
      status: "success",
    });
  } catch (error) {
    run.status = "failed";
    run.error = (error as Error).message;
    process.exitCode = 1;
    console.error(run.error);
  } finally {
    run.finishedAt = new Date().toISOString();
    run.elapsedSeconds = (performance.now() - start) / 1000;
    try {
      await write("latest-run", run);
    } finally {
      try {
        await lock.query("SELECT pg_advisory_unlock(73311,8)");
      } finally {
        lock.release();
        await pool.end();
      }
    }
    console.log(JSON.stringify(run));
  }
}

if (import.meta.main) await main(process.argv.slice(2));
