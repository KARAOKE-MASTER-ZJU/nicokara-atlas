import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { LibraryRow, LibraryVideo } from "@/modules/library/model.js";
import type {
  DirectoryRow,
  Overrides,
} from "@/modules/metadata/sources/fuji/types.js";
import { sync } from "@/modules/metadata/sources/fuji/sync.js";
import {
  labels,
  planDirectory,
} from "@/modules/metadata/sources/fuji/directory.js";
import { createPool } from "@/infra/db/database.js";

const group = <T>(items: T[], key: (item: T) => string) => {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    map.set(id, [...(map.get(id) || []), item]);
  }
  return [...map]
    .filter(([, rows]) => rows.length > 1)
    .map(([key, items]) => ({ key, items }));
};
async function auditDirectory(
  cache: string,
  out: string,
  result: Awaited<ReturnType<typeof sync>> | null,
) {
  const listing: DirectoryRow[] = JSON.parse(
    await readFile(join(out, "raw/list-music.json"), "utf8"),
  ).data;
  const overrides: Partial<Overrides> = JSON.parse(
    await readFile(join(out, "song-overrides.json"), "utf8").catch(() => "{}"),
  );
  const excluded = new Set((overrides.excludedSongIds || []).map(String));
  const { directory } = planDirectory(listing, overrides.excludedSongIds || []);
  const selectedIds = new Set(directory.map((s) => String(s.song_id)));
  const sourceDuplicates = group(
    listing.filter(
      (s) =>
        Object.hasOwn(labels, s.music_type) && !excluded.has(String(s.song_id)),
    ),
    (s) => s.name,
  ).map(({ key, items }) => ({
    title: key,
    keptIds: items
      .filter((s) => selectedIds.has(String(s.song_id)))
      .map((s) => String(s.song_id)),
    songs: items.map((s) => ({
      id: String(s.song_id),
      series: s.music_type,
      url: s.link,
    })),
  }));
  let fresh = 0;
  let expired = 0;
  for (const song of directory) {
    const cached = JSON.parse(
      await readFile(
        join(cache, "raw", `music-${song.song_id}.json`),
        "utf8",
      ).catch(() => "null"),
    );
    if (cached && Date.now() - cached.time < 6 * 86400000) fresh++;
    else expired++;
  }
  return {
    at: new Date().toISOString(),
    scan: result?.report || { mode: "directory-only" },
    sourceDuplicates,
    originalCache: {
      freshMusic: fresh,
      expiredOrMissingMusic: expired,
      requestSpacingMs: 1000,
    },
  };
}

async function auditStoredLibrary() {
  const pool = createPool();
  try {
    const started = performance.now();
    const library = (
      await pool.query<LibraryRow>(
        "SELECT data FROM library_state WHERE id='main'",
      )
    ).rows[0].data;
    const songs = library.tracks.filter((t) =>
      t.id.startsWith("fujiwarahaji:music:"),
    );
    const byTrack = new Map(songs.map((t) => [t.id, t.title]));
    const versions = new Map(
      library.versions
        .filter((v) => byTrack.has(v.trackId))
        .map((v) => [v.id, v.trackId]),
    );
    const videos = library.videos.filter((v) => versions.has(v.songVersionId));
    const describe = (v: LibraryVideo) => ({
      id: v.id,
      title: v.title,
      url: v.url,
      song: byTrack.get(versions.get(v.songVersionId)!),
      trackId: versions.get(v.songVersionId),
    });
    return {
      songs: songs.length,
      resources: videos.length,
      duplicateTitles: group(songs, (t) => t.title).map(({ key, items }) => ({
        title: key,
        ids: items.map((t) => t.id),
      })),
      duplicateResourcesWithinSong: group(
        videos,
        (v) => versions.get(v.songVersionId) + "|" + resourceIdentity(v.url),
      ).map(({ key, items }) => ({ key, resources: items.map(describe) })),
      sharedResourcesAcrossSongs: group(videos, (v) => resourceIdentity(v.url))
        .filter(
          ({ items }) =>
            new Set(items.map((v) => versions.get(v.songVersionId))).size > 1,
        )
        .map(({ key, items }) => ({ key, resources: items.map(describe) })),
      auditSeconds: (performance.now() - started) / 1000,
    };
  } finally {
    await pool.end();
  }
}

export async function main(args: readonly string[]) {
  const cache = resolve(process.env.FUJI_OUT || "outputs/idolmaster-originals");
  const out = resolve(
    process.env.FUJI_AUDIT_OUT || "outputs/fuji-audit-" + Date.now(),
  );
  if (
    out === cache ||
    out.startsWith(cache + "/") ||
    out.startsWith(cache + "\\")
  )
    throw Error("Audit output must be separate from the production cache");
  await mkdir(out, { recursive: true });
  if (!args.includes("--resume")) await cp(cache, out, { recursive: true });
  const directoryOnly = args.includes("--directory-only");
  const result = directoryOnly
    ? null
    : await sync({ out, offline: args.includes("--offline") });
  const report = await auditDirectory(cache, out, result);
  if (process.env.DATABASE_URL)
    Object.assign(report, { library: await auditStoredLibrary() });
  await writeFile(
    join(out, "audit-report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({ auditReport: join(out, "audit-report.json"), ...report }),
  );
}

if (import.meta.main) await main(process.argv.slice(2));
