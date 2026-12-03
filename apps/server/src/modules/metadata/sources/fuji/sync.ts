import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  atomicJson,
  readJson,
} from "@/modules/metadata/collection/snapshot-files.js";
import { FujiClient, sourceTaxonomy } from "./client.js";
import { writeSelection } from "./catalog.js";
import { labels, planDirectory } from "./directory.js";
import { resolveCredits } from "./credits.js";
import type {
  DirectoryRow,
  Evidence,
  FujiId,
  Overrides,
  SelectedSong,
} from "./types.js";

async function readInputs(out: string, mode: string, offline: boolean) {
  const read = async <T>(file: string): Promise<T> =>
    JSON.parse(await readFile(join(out, file), "utf8"));
  const stop = await read("STOP.json").catch(() => null);
  if (stop && !offline)
    throw Error(
      "Access previously stopped; inspect STOP.json before explicitly retrying",
    );
  const overrides: Overrides = await read<Overrides>(
    "song-overrides.json",
  ).catch(() => ({ excludedSongIds: [], unitAssociations: {} }));
  const supplemental = await read<{
    songs: { songId: FujiId; evidence?: Evidence[] }[];
  }>("supplemental-members.json").catch(() => ({ songs: [] }));
  const previous =
    mode === "incremental"
      ? await readJson<SelectedSong[]>(join(out, "selected-songs.json"), [])
      : [];
  if (
    !Array.isArray(previous) ||
    previous.some(
      (song) =>
        !song.songId ||
        !song.title ||
        !Object.hasOwn(labels, song.musicType) ||
        !song.credits?.length,
    )
  )
    throw Error("Invalid Fuji incremental baseline");
  return {
    overrides,
    supplemental: new Map(supplemental.songs.map((s) => [String(s.songId), s])),
    previous: new Map(previous.map((s) => [String(s.songId), s])),
  };
}

async function collectSongs(
  client: FujiClient,
  directory: DirectoryRow[],
  inputs: Awaited<ReturnType<typeof readInputs>>,
  full: boolean,
) {
  const songs: SelectedSong[] = [];
  const pending: { songId: FujiId; title: string; reason: string }[] = [];
  const failures: { songId: FujiId; error: string }[] = [];
  const pages = { pageCalls: 0, pageHits: 0 };
  let reused = 0;
  for (const [index, row] of directory.entries()) {
    try {
      const id = String(row.song_id);
      const prior = inputs.previous.get(id);
      // The directory is authoritative for identity and links. A link-only change
      // keeps the reviewed credits, while a renamed or reclassified song needs a fresh detail.
      if (
        prior &&
        prior.title === row.name &&
        prior.musicType === row.music_type
      ) {
        songs.push({ ...prior, sourceUrl: row.link });
        reused++;
        continue;
      }
      const detail = await client.get("music", row.song_id, {
        refresh: full || Boolean(prior),
      });
      if (!detail) throw Error("Missing song cache");
      const credits = await resolveCredits(
        client,
        row,
        detail,
        inputs.overrides,
        inputs.supplemental,
        pages,
      );
      if (!credits.credits.length) {
        pending.push({
          songId: row.song_id,
          title: row.name,
          reason: "来源成员和组合均为空",
        });
        continue;
      }
      songs.push({
        songId: id,
        title: row.name,
        musicType: row.music_type,
        series: labels[row.music_type],
        sourceUrl: row.link,
        ...credits,
        collectedAt: detail.collectedAt,
      });
    } catch (error) {
      failures.push({ songId: row.song_id, error: (error as Error).message });
      if (client.blocked) break;
    }
    if ((index + 1) % 100 === 0)
      console.log(
        `fuji: ${index + 1}/${directory.length}, HTTP ${JSON.stringify(client.stats.calls)}`,
      );
  }
  return { songs, pending, failures, pages, reused };
}

function collectionReport(
  started: number,
  mode: string,
  listing: DirectoryRow[],
  plan: ReturnType<typeof planDirectory>,
  result: Awaited<ReturnType<typeof collectSongs>>,
  stats: FujiClient["stats"],
) {
  const { songs, pending, failures, pages, reused } = result;
  return {
    at: new Date().toISOString(),
    elapsedSeconds: (Date.now() - started) / 1000,
    directorySongs: listing.length,
    selectedDirectory: plan.directory.length,
    retained: songs.length,
    pending: pending.length,
    excludedCover: listing.filter((s) => s.music_type === "cover").length,
    excludedRemix: listing.filter((s) => s.music_type === "remix").length,
    deletedByUser: plan.excludedIds.length,
    deduplicated: plan.merged.length,
    stats,
    ...pages,
    failures,
    status: failures.length ? "failed" : "success",
    mode,
    reusedSongDetails: reused,
    refreshedSongDetails: songs.length - reused,
    identity: { merged: plan.merged, nameCollisions: plan.nameCollisions },
  };
}

export async function sync({
  out = process.env.FUJI_OUT ?? "outputs/idolmaster-originals",
  offline = false,
  mode = "incremental",
  delay = Number(process.env.FUJI_DELAY_MS ?? 1000),
} = {}) {
  if (!["incremental", "full"].includes(mode))
    throw Error("Unsupported Fuji sync mode");
  out = resolve(out);
  await mkdir(join(out, "raw"), { recursive: true });
  const started = Date.now();
  const inputs = await readInputs(out, mode, offline);
  const client = new FujiClient(out, {
    delay,
    offline,
    ttl: 6 * 86400000,
    acceptTaxonomy: sourceTaxonomy,
  });
  const listing = await client.get("list", "music", { refresh: true });
  if (!listing?.data.length) throw Error("Music directory missing/empty");
  const plan = planDirectory(listing.data, inputs.overrides.excludedSongIds);
  const result = await collectSongs(
    client,
    plan.directory,
    inputs,
    mode === "full",
  );
  const report = collectionReport(
    started,
    mode,
    listing.data,
    plan,
    result,
    client.stats,
  );
  await atomicJson(join(out, "song-identity-review.json"), report.identity);
  await atomicJson(join(out, "sync-report.json"), report);
  await atomicJson(join(out, "pending-review.json"), result.pending);
  await atomicJson(join(out, "sync-report-" + Date.now() + ".json"), report);
  if (result.failures.length)
    throw Error(
      `Source failures (${result.failures.length}); production unchanged`,
    );
  const catalog = await writeSelection(out, result.songs, listing.collectedAt);
  console.log(JSON.stringify(report));
  return { songs: result.songs, catalog, report };
}
export async function main(args: readonly string[]) {
  await sync({
    offline: args.includes("--offline"),
    mode: args.includes("--full") ? "full" : "incremental",
  });
}
if (import.meta.main) await main(process.argv.slice(2));
