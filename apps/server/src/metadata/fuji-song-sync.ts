import type {
  Cached,
  Credit,
  DirectoryRow,
  Evidence,
  FujiEndpoint,
  FujiId,
  Overrides,
  SelectedSong,
  Taxonomy,
} from "./fuji-source.js";
import type { FujiOptions } from "./fuji-client.js";
type Selection = Pick<
  SelectedSong,
  "members" | "units" | "credits" | "kind" | "sourceUrls"
>;
interface SongClientOptions extends FujiOptions {
  refreshDirectory: boolean;
  refreshDetails: boolean;
  changedIds: Set<string>;
}
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FujiClient } from "./fuji-client.js";
import { atomicJson } from "../modules/metadata/collection/snapshot-files.js";
import {
  emptyCatalog,
  projects,
  addTrack,
  sourceRef,
} from "../domains/metadata/rules/model.js";
import { key } from "../modules/metadata/identity.js";
import { validateCatalog } from "../domains/metadata/metadata.js";
import { labels } from "../domains/metadata/rules/fuji-labels.js";
import { planDirectory } from "./fuji-song-identity.js";
export { labels } from "../domains/metadata/rules/fuji-labels.js";
export function selectDirectory(list: DirectoryRow[], excluded: FujiId[] = []) {
  return planDirectory(list, excluded).directory;
}
export function extractEvidence(response: Cached<Taxonomy>, songId: FujiId) {
  const d = response.data,
    entries: Evidence[] = [];
  for (const [index, t] of (d.song ?? d.music ?? []).entries())
    if (String(t.song_id) === String(songId)) {
      if (String(t.flag ?? "").includes("offvocal")) continue;
      if (d.setlist === true && (t.member ?? []).some((p) => p.type === "idol"))
        entries.push({
          kind: d.type === "live" ? "现场演唱成员" : "唱片曲目成员",
          members: t.member!.filter((p) => p.type === "idol"),
          url: response.url,
          localKey: `local:${d.type}:${d.tax_id}:row:${index}`,
        });
      for (const u of t.unit ?? [])
        entries.push({
          kind: "关联组合成员（非该曲实际阵容）",
          members: u.member ?? [],
          unit: u,
          url: response.url,
        });
    }
  return entries;
}
export function pickCredits(entries: Evidence[]): Selection {
  const direct = entries.filter(
      (e) => e.kind !== "关联组合成员（非该曲实际阵容）" && e.members.length,
    ),
    chosen = direct.length ? direct : entries;
  const members = new Map<string, Credit>(),
    units = new Map<string, Credit>();
  for (const e of entries)
    if (e.unit?.name) units.set(String(e.unit.tax_id ?? e.unit.name), e.unit);
  for (const e of chosen)
    for (const p of e.members ?? [])
      if (p.type === "idol" && p.name)
        members.set(String(p.tax_id ?? p.name), p);
  return {
    members: [...members.values()],
    units: [...units.values()],
    credits: members.size ? [...members.values()] : [...units.values()],
    kind: direct.length
      ? [...new Set(direct.map((e) => e.kind))].join("；")
      : members.size
        ? "关联组合成员（非该曲实际阵容）"
        : units.size
          ? "组合名义（来源member为空）"
          : "缺少成员和组合",
    sourceUrls: [...new Set(chosen.map((e) => e.url))],
  };
}
export function makeCatalog(songs: SelectedSong[], collectedAt: string) {
  const catalog = emptyCatalog();
  catalog.projects = [projects[2]];
  for (const s of songs) {
    const observedAt = s.collectedAt ?? collectedAt;
    const track = addTrack(
      catalog,
      projects[2],
      {
        song_id: s.songId,
        name: s.title,
        music_type: s.musicType,
        link: s.sourceUrl,
      },
      observedAt,
    );
    track.songType = "original";
    Object.assign(track, { fuji: s });
    const performerIds = s.credits.map((p) => {
      const id =
        p.tax_id != null
          ? `fujiwarahaji:${p.type ?? "idol"}:${p.tax_id}`
          : `fujiwarahaji:local-performer:${key(p.name)}`;
      if (!catalog.performers.some((q) => q.id === id))
        catalog.performers.push({
          id,
          projectId: "idolmaster",
          name: p.name,
          kind: p.type === "unit" ? ("group" as const) : ("person" as const),
          cv: p.cv ?? null,
          source: sourceRef(
            projects[2],
            p.tax_id != null ? `${p.type}:${p.tax_id}` : `local-name:${p.name}`,
            p.link ?? s.sourceUrl,
            observedAt,
          ),
        });
      return id;
    });
    const version = {
      id: `fujiwarahaji:associated:${s.songId}`,
      trackId: track.id,
      projectId: "idolmaster",
      performerIds: [...new Set(performerIds)],
      songType: "original" as const,
      variant: [],
      fuji: s,
      recordingLevel: false,
      localKey: `local:song-associated:${s.songId}`,
      sources: [
        sourceRef(
          projects[2],
          `music:${s.songId}:associated-members`,
          s.sourceUrl,
          observedAt,
        ),
      ],
    };
    catalog.versions.push(version);
  }
  validateCatalog(catalog);
  return catalog;
}
class SongClient extends FujiClient {
  readonly refreshDirectory: boolean;
  readonly refreshDetails: boolean;
  readonly changedIds: Set<string>;
  constructor(out: string, options: SongClientOptions) {
    super(out, options);
    this.refreshDirectory = options.refreshDirectory;
    this.refreshDetails = options.refreshDetails;
    this.changedIds = options.changedIds;
  }
  valid(raw: unknown, k: FujiEndpoint, id: FujiId | null) {
    const d = raw as Taxonomy | null;
    if (k === "tax")
      return (
        ["disc", "live", "unit"].includes(d?.type ?? "") &&
        String(d!.tax_id) === String(id)
      );
    return super.valid(d, k, id);
  }
  async cached(k: FujiEndpoint, id: FujiId | null) {
    if (
      !this.offline &&
      ((k === "list" && this.refreshDirectory) ||
        (k === "music" &&
          (this.refreshDetails || this.changedIds?.has(String(id)))))
    )
      return null;
    return super.cached(k, id);
  }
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
  const read = async <T>(p: string): Promise<T> =>
    JSON.parse(await readFile(join(out, p), "utf8"));
  const stopped = await read("STOP.json").catch(() => null);
  if (stopped && !offline)
    throw Error(
      "Access previously stopped; inspect STOP.json before explicitly retrying",
    );
  const overrides = await read<Overrides>("song-overrides.json").catch(
    () => ({ excludedSongIds: [], unitAssociations: {} }) as Overrides,
  );
  const seed = await read<{
    songs: { songId: FujiId; evidence?: Evidence[] }[];
  }>("supplemental-members.json").catch(() => ({ songs: [] }));
  const seedById = new Map(seed.songs.map((s) => [String(s.songId), s]));
  const previous =
    mode === "incremental"
      ? await read<SelectedSong[]>("selected-songs.json").catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        })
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
  const previousById = new Map(
      previous.map((song) => [String(song.songId), song]),
    ),
    changedIds = new Set<string>();
  const client = new SongClient(out, {
    delay,
    offline,
    ttl: 6 * 86400000,
    refreshDirectory: true,
    refreshDetails: mode === "full",
    changedIds,
  });
  const listing = await client.get("list", "music");
  if (!listing?.data.length) throw Error("Music directory missing/empty");
  const identity = planDirectory(listing.data, overrides.excludedSongIds);
  const { directory } = identity,
    songs: SelectedSong[] = [],
    pending = [],
    failures = [];
  let pageCalls = 0,
    pageHits = 0,
    reusedSongDetails = 0;
  for (const [index, row] of directory.entries()) {
    try {
      const prior = previousById.get(String(row.song_id));
      if (
        prior &&
        prior.title === row.name &&
        prior.musicType === row.music_type
      ) {
        songs.push({ ...prior, sourceUrl: row.link });
        reusedSongDetails++;
        continue;
      }
      if (prior) changedIds.add(String(row.song_id));
      const response = await client.get("music", row.song_id);
      if (!response) throw Error("Missing song cache");
      const d = response.data;
      let selected: Selection = {
        members: (d.member ?? []).filter((p) => p.name),
        units: [],
        credits: (d.member ?? []).filter((p) => p.name),
        kind: "歌曲级关联成员（可能跨版本）",
        sourceUrls: [response.url],
      };
      if (!selected.credits.length) {
        const entries: Evidence[] = [],
          association = overrides.unitAssociations[String(row.song_id)];
        if (association) {
          const r = await client.get("tax", association.unitId);
          if (r?.data.type === "unit")
            entries.push({
              kind: "关联组合成员（非该曲实际阵容）",
              members: r.data.member ?? [],
              unit: r.data,
              url: r.url,
            });
        } else {
          // Previously successful probes are reused; never enumerate all discs or events.
          const known = seedById.get(String(row.song_id));
          const ids = [
            ...new Set([
              ...(known?.evidence ?? []).map((e) =>
                new URL(e.url).searchParams.get("id"),
              ),
              ...(d.disc ?? []).map((t) => String(t.tax_id)),
            ]),
          ];
          for (const id of ids) {
            const r = await client.get("tax", id);
            if (r) entries.push(...extractEvidence(r, row.song_id));
          }
          if (!entries.some((e) => e.members?.length))
            for (const live of d.live ?? []) {
              const r = await client.get("tax", live.tax_id);
              if (r) entries.push(...extractEvidence(r, row.song_id));
              if (entries.some((e) => e.members?.length)) break;
            }
          if (!entries.length) {
            const file = join(out, "raw", `page-music-${row.song_id}.html`),
              meta = join(out, "raw", `page-music-${row.song_id}.json`);
            let html;
            const page = await read<{ time: number }>(
              `raw/page-music-${row.song_id}.json`,
            ).catch(() => null);
            if (offline || (page && Date.now() - page.time < 6 * 86400000))
              html = await readFile(file, "utf8").catch(() => null);
            // Old HTML caches were saved without metadata; reuse once and date their provenance explicitly.
            if (!html && !page)
              html = await readFile(file, "utf8").catch(() => null);
            if (html) pageHits++;
            else if (!offline) {
              await new Promise((r) =>
                setTimeout(r, Math.max(0, client.last + delay - Date.now())),
              );
              client.last = Date.now();
              pageCalls++;
              const r = await fetch(row.link, {
                headers: {
                  "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)",
                },
                signal: AbortSignal.timeout(30000),
              });
              html = await r.text();
              if (
                r.status === 403 ||
                /captcha|cf-chl-|verify you are human/i.test(html)
              ) {
                await atomicJson(join(out, "STOP.json"), {
                  url: row.link,
                  status: r.status,
                  reason: "challenge_or_403",
                });
                client.blocked = true;
                throw Error("challenge_or_403");
              }
              if (!r.ok) throw Error(`Page HTTP ${r.status}`);
              await writeFile(file, html);
              await atomicJson(meta, { url: row.link, time: Date.now() });
            }
            if (html) {
              const unitRow = html.match(
                /<tr[^>]*>\s*<t[hd][^>]*>\s*ユニット\s*<\/t[hd]>[\s\S]*?<\/tr>/,
              )?.[0];
              for (const match of (unitRow ?? "").matchAll(
                /href=["']https:\/\/fujiwarahaji\.me\/unit\/(\d+)\/?["']/g,
              )) {
                const r = await client.get("tax", match[1]);
                if (r)
                  entries.push({
                    kind: "关联组合成员（非该曲实际阵容）",
                    members: r.data.member ?? [],
                    unit: r.data,
                    url: r.url,
                  });
              }
            }
          }
        }
        selected = pickCredits(entries);
      }
      if (!selected.credits.length) {
        pending.push({
          songId: row.song_id,
          title: row.name,
          reason: "来源成员和组合均为空",
        });
        continue;
      }
      songs.push({
        songId: String(row.song_id),
        title: row.name,
        musicType: row.music_type,
        series: labels[row.music_type],
        sourceUrl: row.link,
        ...selected,
        collectedAt: response.collectedAt,
      });
    } catch (e) {
      failures.push({ songId: row.song_id, error: (e as Error).message });
      if (client.blocked) break;
    }
    if ((index + 1) % 100 === 0)
      console.log(
        `fuji: ${index + 1}/${directory.length}, HTTP ${JSON.stringify(client.stats.calls)}`,
      );
  }
  const report = {
    at: new Date().toISOString(),
    elapsedSeconds: (Date.now() - started) / 1000,
    directorySongs: listing.data.length,
    selectedDirectory: directory.length,
    retained: songs.length,
    pending: pending.length,
    excludedCover: listing.data.filter((s) => s.music_type === "cover").length,
    excludedRemix: listing.data.filter((s) => s.music_type === "remix").length,
    deletedByUser: overrides.excludedSongIds.length,
    deduplicated:
      listing.data.filter(
        (s) =>
          Object.hasOwn(labels, s.music_type) &&
          !overrides.excludedSongIds.map(String).includes(String(s.song_id)),
      ).length - directory.length,
    stats: client.stats,
    pageCalls,
    pageHits,
    failures,
    status: failures.length ? "failed" : "success",
    mode,
    reusedSongDetails,
    refreshedSongDetails: songs.length - reusedSongDetails,
  };
  report.deletedByUser = identity.excludedIds.length;
  report.deduplicated = identity.merged.length;
  const reportIdentity = {
    merged: identity.merged,
    nameCollisions: identity.nameCollisions,
  };
  Object.assign(report, { identity: reportIdentity });
  await atomicJson(join(out, "song-identity-review.json"), reportIdentity);
  await atomicJson(join(out, "sync-report.json"), report);
  await atomicJson(join(out, "pending-review.json"), pending);
  await atomicJson(join(out, `sync-report-${Date.now()}.json`), report);
  if (failures.length)
    throw Error(`Source failures (${failures.length}); production unchanged`);
  const catalog = makeCatalog(songs, listing.collectedAt);
  await atomicJson(join(out, "selected-songs.json"), songs);
  await atomicJson(join(out, "song-catalog.json"), catalog);
  const headers = [
    "来源歌曲ID",
    "完整歌名",
    "系列",
    "歌手名称",
    "成员来源",
    "来源URL",
    "补充来源URL",
    "许可",
  ];
  const q = (v: unknown) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
  await writeFile(
    join(out, "server-songs.csv"),
    "\uFEFF" +
      [
        headers,
        ...songs.map((s) => [
          s.songId,
          s.title,
          s.series,
          s.credits.map((p) => p.name).join("、"),
          s.kind,
          s.sourceUrl,
          s.sourceUrls.join("；"),
          "アイマス楽曲DB ふじわらはじめ / CC BY-NC 4.0",
        ]),
      ]
        .map((r) => r.map(q).join(","))
        .join("\r\n") +
      "\r\n",
  );
  console.log(JSON.stringify(report));
  return { songs, catalog, report };
}
export async function main(args: readonly string[]) {
  await sync({
    offline: args.includes("--offline"),
    mode: args.includes("--full") ? "full" : "incremental",
  });
}
if (import.meta.main) await main(process.argv.slice(2));
