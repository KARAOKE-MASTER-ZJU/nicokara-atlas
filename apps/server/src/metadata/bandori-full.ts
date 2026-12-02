import type {
  MetadataCatalog,
  MetadataTrack,
  MetadataVersion,
  MetadataSource,
  MetadataPerformer,
} from "../domains/metadata/catalog.js";
import { mkdir, writeFile } from "node:fs/promises";
import { HttpClient } from "../modules/metadata/collection/http-client.js";
import { atomicJson } from "../modules/metadata/collection/snapshot-files.js";
import { robotsPolicy } from "../modules/metadata/collection/access-policy.js";
import { key } from "../modules/metadata/identity.js";
import { review } from "../domains/metadata/rules/model.js";
interface Track extends MetadataTrack {
  aliases: string[];
  sources: MetadataSource[];
}
interface Version extends MetadataVersion {
  vocalistIds: string[];
  basis: string;
}
interface Performer extends MetadataPerformer {
  aliases: string[];
  sources: MetadataSource[];
}
interface Catalog extends MetadataCatalog {
  tracks: Track[];
  versions: Version[];
  performers: Performer[];
}
interface SongRecord {
  title: string;
  aliases: string[];
  performerIds: string[];
  vocalistIds?: string[];
  source: MetadataSource;
  songType: MetadataTrack["songType"];
  sourceType: string;
  basis: string;
}
interface BestdoriSong {
  musicTitle: (string | null)[];
  publishedAt?: (string | null)[];
  bandId: number;
  tag: string;
}
type SourceId = string | number;
interface LocalizedText {
  id: SourceId;
  japanese?: string;
  english?: string;
  traditionalChinese?: string;
  simplifiedChinese?: string;
  korean?: string;
}
interface MoenotesMusic {
  id: SourceId;
  titleTextID: SourceId;
  bandNameTextID?: SourceId;
  bandIDs: SourceId[];
  vocalCharacterIDs?: SourceId[];
  musicCategories?: SourceId[];
  anotherVocalIDs?: SourceId[];
}
interface NamedEntry {
  id: SourceId;
  nameTextID: SourceId;
}
interface CollectionFailure {
  stage: string;
  url: string;
  status: number | null;
  reason: string;
  collectedAt: string;
}
export interface BandoriCollectionReport {
  collectedAt: string;
  region: string;
  sourceCounts: {
    bestdoriAllRegions?: number;
    bestdori?: number;
    moenotes?: number;
    moenotesRegions?: Record<string, number>;
  };
  failures: CollectionFailure[];
}

const norm = (value: string) => value.normalize("NFC").trim();
export function mergeRecords(catalog: Catalog, records: SongRecord[]) {
  for (const r of records) {
    const titles = [r.title, ...r.aliases].map(norm);
    const matches = catalog.tracks.filter(
      (t) =>
        [t.title, ...t.aliases].some((s) => titles.includes(norm(s))) &&
        catalog.versions.some(
          (v) =>
            v.trackId === t.id &&
            JSON.stringify(v.performerIds) === JSON.stringify(r.performerIds),
        ),
    );
    let track = matches.length === 1 ? matches[0] : null;
    if (matches.length > 1)
      review(catalog, "ambiguous_cross_database_match", {
        source: r.source.id,
        trackIds: matches.map((t) => t.id),
      });
    if (!track) {
      track = {
        id: `bandori:music:${key(r.source.source, r.source.sourceId)}`,
        projectId: "bang-dream",
        subproject: null,
        title: r.title,
        aliases: r.aliases,
        language: null,
        songType: r.songType,
        sourceType: r.sourceType,
        source: r.source,
        sources: [r.source],
      };
      catalog.tracks.push(track);
      for (const candidate of catalog.tracks.filter(
        (t) => t !== track && norm(t.title) === norm(track!.title),
      ))
        review(catalog, "same_title_different_credit", {
          trackIds: [candidate.id, track.id],
        });
    } else {
      track.aliases = [
        ...new Set([
          ...track.aliases,
          ...titles.filter((t) => t !== track!.title),
        ]),
      ];
      track.sources.push(r.source);
      if (track.songType && r.songType && track.songType !== r.songType) {
        review(catalog, "song_type_conflict", {
          trackId: track.id,
          source: r.source.id,
          values: [track.songType, r.songType],
        });
        track.songType = null;
        track.typeConflict = true;
      } else if (!track.typeConflict) track.songType ??= r.songType;
    }
    if (!r.performerIds.length) {
      review(catalog, "missing_actual_performer", {
        trackId: track.id,
        source: r.source.id,
      });
      continue;
    }
    const id = `metadata:${key(track.id, r.performerIds, [])}`;
    let v = catalog.versions.find((v) => v.id === id);
    if (!v) {
      v = {
        id,
        trackId: track.id,
        projectId: "bang-dream",
        performerIds: r.performerIds,
        vocalistIds: r.vocalistIds || [],
        variant: [],
        language: null,
        songType: track.songType,
        sources: [r.source],
        basis: r.basis,
      };
      catalog.versions.push(v);
    } else {
      v.sources.push(r.source);
      v.vocalistIds = [
        ...new Set([...v.vocalistIds, ...(r.vocalistIds || [])]),
      ];
      v.songType = track.songType;
    }
  }
}
export async function main(args: readonly string[]) {
  const jpOnly = args.includes("--jp-only");
  const outputRoot = process.env.BANDORI_OUTPUT_ROOT || "outputs";
  const out = outputRoot + (jpOnly ? "/bang-dream-jp" : "/bang-dream");
  await mkdir(out, { recursive: true });
  // Daily runs must revalidate the directory, rather than reuse yesterday's 24h cache.
  const http = new HttpClient(outputRoot + "/bang-dream/cache", {
    ttl: args.includes("--refresh") ? 0 : 86400000,
  });
  const catalog: Catalog = {
    schemaVersion: 1,
    projects: [
      {
        id: "bang-dream",
        name: "BanG Dream!",
        source: "bestdori",
        sources: ["bestdori", "moenotes"],
        origin: "https://bestdori.com",
        api: "https://bestdori.com/api/",
      },
    ],
    tracks: [],
    performers: [],
    versions: [],
    sources: [],
    reviews: [],
  };
  const failures: CollectionFailure[] = [];
  const records: SongRecord[] = [];
  const counts: BandoriCollectionReport["sourceCounts"] = {};
  const ref = (
    source: MetadataSource["source"],
    id: string,
    url: string,
    collectedAt: string,
  ): MetadataSource => ({
    id: `${source}:${id}`,
    source,
    sourceId: String(id),
    url,
    collectedAt,
  });
  async function task(stage: string, url: string, fn: () => Promise<void>) {
    try {
      return await fn();
    } catch (e) {
      failures.push({
        stage,
        url,
        status: (e as { status?: number }).status ?? null,
        reason: (e as Error).message,
        collectedAt: new Date().toISOString(),
      });
      return null;
    }
  }
  function actor(
    name: string,
    kind: "person" | "group",
    source: MetadataSource,
    aliases: string[] = [],
  ) {
    const id = `bandori:${kind}:${key(norm(name))}`;
    let p = catalog.performers.find(
      (p) =>
        p.kind === kind &&
        (p.sources.some((s) => s.id === source.id) ||
          [p.name, ...p.aliases].map(norm).includes(norm(name))),
    );
    if (!p) {
      p = {
        id,
        projectId: "bang-dream",
        name,
        kind,
        aliases,
        source,
        sources: [source],
      };
      catalog.performers.push(p);
    } else if (!p.sources.some((s) => s.id === source.id))
      p.sources.push(source);
    return p.id;
  }
  await task(
    "bestdori",
    "https://bestdori.com/api/songs/all.7.json",
    async () => {
      const policy = await http.request("https://bestdori.com/robots.txt", {
        json: false,
        policyProbe: true,
      });
      if (/<html|<!doctype/i.test(policy.data)) {
        const home = await http.request("https://bestdori.com/", {
          json: false,
          policyProbe: true,
        });
        if (policy.data !== home.data)
          throw new Error("Unverified robots fallback");
        http.access.policies.set("https://bestdori.com", robotsPolicy(""));
        await atomicJson(`${out}/bestdori-policy.json`, {
          reason:
            "Missing robots file is routed to the identical public SPA; no directives published",
          url: policy.url,
          collectedAt: policy.collectedAt,
        });
      } else
        http.access.policies.set(
          "https://bestdori.com",
          robotsPolicy(policy.data),
        );
      const listing = await http.request<Record<string, BestdoriSong>>(
        "https://bestdori.com/api/songs/all.7.json",
      );
      const bands = await http.request<
        Record<string, { bandName: (string | null)[] }>
      >("https://bestdori.com/api/bands/all.1.json");
      if (Array.isArray(listing.data) || !listing.data["1"]?.musicTitle)
        throw new Error("Invalid Bestdori directory");
      counts.bestdoriAllRegions = Object.keys(listing.data).length;
      counts.bestdori = 0;
      for (const [id, s] of Object.entries(listing.data)) {
        if (jpOnly && (!s.musicTitle[0] || !s.publishedAt?.[0])) continue;
        counts.bestdori++;
        const title = jpOnly ? s.musicTitle[0] : s.musicTitle.find(Boolean);
        if (!title) throw new Error(`Missing title ${id}`);
        const source = ref(
          "bestdori",
          `music:${id}`,
          `https://bestdori.com/info/songs/${id}`,
          listing.collectedAt,
        );
        const band = bands.data[s.bandId]?.bandName;
        // The Collaboration bucket is not an actual performing group.
        const bandName = jpOnly ? band?.[0] : band?.find(Boolean);
        const performers =
          bandName && s.bandId !== 24
            ? [
                actor(
                  bandName,
                  "group",
                  ref(
                    "bestdori",
                    `band:${s.bandId}`,
                    "https://bestdori.com/api/bands/all.1.json",
                    bands.collectedAt,
                  ),
                  jpOnly
                    ? [bandName]
                    : band!.filter((name): name is string => Boolean(name)),
                ),
              ]
            : [];
        records.push({
          title,
          aliases: jpOnly
            ? []
            : [
                ...new Set(
                  s.musicTitle.filter(
                    (x): x is string => Boolean(x) && x !== title,
                  ),
                ),
              ],
          performerIds: performers.sort(),
          source,
          songType:
            s.tag === "normal"
              ? "original"
              : s.tag === "anime"
                ? "cover"
                : null,
          sourceType: s.tag,
          basis: "source_song_band_credit",
        });
      }
    },
  );
  await task(
    "moenotes-index",
    "https://metadata.bdon.moe/index.json",
    async () => {
      await http.verifyPolicy("https://bdon.moe");
      await http.verifyPolicy("https://metadata.bdon.moe");
      const index = await http.request<{
        regions: Record<string, { path: string }>;
      }>("https://metadata.bdon.moe/index.json");
      const songIds = new Set<SourceId>();
      const regionCounts: Record<string, number> = {};
      counts.moenotesRegions = regionCounts;
      if (jpOnly && !index.data.regions.jp)
        throw new Error("Moenotes JP directory is missing");
      for (const [region, entry] of Object.entries(index.data.regions).filter(
        ([region]) => !jpOnly || region === "jp",
      ))
        await task(
          `moenotes:${region}`,
          `https://metadata.bdon.moe${entry.path}`,
          async () => {
            async function readTable<T extends object>(name: string) {
              const response = await http.request<
                { _allData?: unknown } | Record<string, unknown>[]
              >(`https://metadata.bdon.moe${entry.path}${name}.json`);
              const rows =
                (!Array.isArray(response.data) && response.data._allData) ||
                response.data;
              if (!Array.isArray(rows)) throw new Error(`Invalid ${name}`);
              return {
                response,
                rows: rows.map(
                  (row: Record<string, unknown>) =>
                    Object.fromEntries(
                      Object.entries(row).map(([key, value]) => [
                        key.replace(/^_/, ""),
                        value,
                      ]),
                    ) as T,
                ),
              };
            }
            const tables = {
              MasterLiveMusic:
                await readTable<MoenotesMusic>("MasterLiveMusic"),
              MasterBand: await readTable<NamedEntry>("MasterBand"),
              MasterCharacter: await readTable<NamedEntry>("MasterCharacter"),
              MasterText: await readTable<LocalizedText>("MasterText"),
              MasterLiveMusicCategory: await readTable<{
                id: SourceId;
                textKey: SourceId;
              }>("MasterLiveMusicCategory"),
            };
            const texts = new Map(tables.MasterText.rows.map((t) => [t.id, t]));
            const text = (id: SourceId | undefined) => {
              const t = id === undefined ? undefined : texts.get(id);
              return jpOnly
                ? t?.japanese || null
                : t?.japanese ||
                    t?.english ||
                    t?.traditionalChinese ||
                    t?.simplifiedChinese ||
                    t?.korean ||
                    null;
            };
            const bands = new Map(tables.MasterBand.rows.map((t) => [t.id, t]));
            const chars = new Map(
              tables.MasterCharacter.rows.map((t) => [t.id, t]),
            );
            regionCounts[region] = tables.MasterLiveMusic.rows.length;
            for (const s of tables.MasterLiveMusic.rows) {
              songIds.add(s.id);
              const title = text(s.titleTextID);
              if (!title) throw new Error(`Missing title ${s.id}`);
              const source = ref(
                "moenotes",
                `music:${s.id}:region:${region}`,
                `https://bdon.moe/music/${s.id}`,
                tables.MasterLiveMusic.response.collectedAt,
              );
              const credits = s.bandNameTextID
                ? [text(s.bandNameTextID)]
                : s.bandIDs.map((id) => text(bands.get(id)?.nameTextID));
              const performerIds = credits
                .filter((name): name is string => Boolean(name))
                .map((name) =>
                  actor(
                    name,
                    "group",
                    ref(
                      "moenotes",
                      `band:${key(name)}`,
                      `https://metadata.bdon.moe${entry.path}MasterBand.json`,
                      source.collectedAt,
                    ),
                  ),
                )
                .sort();
              const vocalistIds = (s.vocalCharacterIDs || [])
                .map((id) => {
                  const name = text(chars.get(id)?.nameTextID);
                  return name
                    ? actor(
                        name,
                        "person",
                        ref(
                          "moenotes",
                          `character:${id}`,
                          `https://bdon.moe/characters/${id}`,
                          source.collectedAt,
                        ),
                      )
                    : null;
                })
                .filter((id): id is string => Boolean(id));
              const categoryNames = (s.musicCategories || []).map((id) =>
                text(
                  tables.MasterLiveMusicCategory.rows.find((c) => c.id === id)
                    ?.textKey,
                ),
              );
              const aliases = jpOnly
                ? []
                : Object.values(texts.get(s.titleTextID) || {}).filter(
                    (x: unknown): x is string =>
                      typeof x === "string" &&
                      Boolean(x) &&
                      x !== s.titleTextID &&
                      x !== title &&
                      !/^Music_(Tilte|Title)_\d+$/.test(x),
                  );
              const original =
                categoryNames.includes("オリジナル") ||
                categoryNames.includes("Original");
              records.push({
                title,
                aliases: [...new Set(aliases)],
                performerIds: performerIds.length
                  ? performerIds
                  : [...vocalistIds].sort(),
                vocalistIds,
                source,
                songType: original ? "original" : null,
                sourceType: categoryNames.join(","),
                basis: "source_band_and_vocal_character_credit",
              });
              // Alternate vocal IDs denote separate singers, never a union with the default version.
              for (const id of s.anotherVocalIDs || []) {
                const name = text(chars.get(id)?.nameTextID);
                if (!name) {
                  review(catalog, "unknown_alternate_vocal", {
                    source: source.id,
                    characterId: id,
                  });
                  continue;
                }
                const person = actor(
                  name,
                  "person",
                  ref(
                    "moenotes",
                    `character:${id}`,
                    `https://bdon.moe/characters/${id}`,
                    source.collectedAt,
                  ),
                );
                records.push({
                  title,
                  aliases,
                  performerIds: [person],
                  vocalistIds: [person],
                  source: {
                    ...source,
                    id: `${source.id}:another:${id}`,
                    sourceId: `${source.sourceId}:another:${id}`,
                  },
                  songType: original ? "original" : null,
                  sourceType: categoryNames.join(","),
                  basis: "explicit_alternate_vocal",
                });
              }
            }
          },
        );
      counts.moenotes = songIds.size;
    },
  );
  mergeRecords(catalog, records);
  await atomicJson(`${out}/catalog.json`, catalog);
  await atomicJson(`${out}/records.json`, records);
  await atomicJson(`${out}/failures.json`, failures);
  const report = {
    collectedAt: new Date().toISOString(),
    region: jpOnly ? "jp" : "all",
    sourceCounts: counts,
    inputRecords: records.length,
    tracks: catalog.tracks.length,
    versions: catalog.versions.length,
    unknownSinger: catalog.tracks.filter(
      (t) => !catalog.versions.some((v) => v.trackId === t.id),
    ).length,
    types: Object.fromEntries(
      ["original", "cover", null].map((type) => [
        type ?? "unknown",
        catalog.versions.filter((v) => v.songType === type).length,
      ]),
    ),
    reviews: catalog.reviews.length,
    failures,
    groups: catalog.performers
      .filter((p) => p.kind === "group")
      .map((p) => ({
        name: p.name,
        versions: catalog.versions.filter((v) => v.performerIds.includes(p.id))
          .length,
      })),
  };
  await atomicJson(`${out}/report.json`, report);
  await writeFile(
    `${out}/REPORT.md`,
    [
      "# 邦多利采集结果",
      "",
      JSON.stringify(report, null, 2),
      "",
      "计数是当前目录处理结果，不是完整率。Bestdori normal=Original、anime=Cover、tie_up=Extra。Moenotes 的 Original 分类确定原创，其余分类是体裁，不推测翻唱；同版本 Bestdori 明确 COVER 时可沿用。联动分类不当歌手。同名但不同歌手分别记录；跨库精确原文或来源别名与同一组合才能合并。歌手角色关联与组合均为实体。只读取元数据，不读取媒体或歌词。",
    ].join("\n"),
  );
  console.log(JSON.stringify({ ...report, groups: undefined }, null, 2));
}

if (import.meta.main) await main(process.argv.slice(2));
