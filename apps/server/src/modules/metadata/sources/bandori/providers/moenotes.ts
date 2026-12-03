import type { HttpClient } from "@/modules/metadata/collection/http-client.js";
import { key } from "@/modules/metadata/identity.js";
import {
  sourceReference,
  type SongEvidence,
  type PerformerCredit,
  type BandoriCollectionReport,
} from "./evidence.js";

const origin = "https://metadata.bdon.moe";
export const moenotesIndex = origin + "/index.json";
type Id = string | number;
interface TextRow {
  id: Id;
  japanese?: string;
  english?: string;
  traditionalChinese?: string;
  simplifiedChinese?: string;
  korean?: string;
}
interface NamedRow {
  id: Id;
  nameTextID: Id;
}
interface Music {
  id: Id;
  titleTextID: Id;
  bandNameTextID?: Id;
  bandIDs: Id[];
  vocalCharacterIDs?: Id[];
  musicCategories?: Id[];
  anotherVocalIDs?: Id[];
}
interface Category {
  id: Id;
  textKey: Id;
}
async function readTable<T>(http: HttpClient, base: string, name: string) {
  const response = await http.request<
    { _allData?: unknown } | Record<string, unknown>[]
  >(base + name + ".json");
  const rows =
    (!Array.isArray(response.data) && response.data._allData) || response.data;
  if (!Array.isArray(rows)) throw new Error("Invalid " + name);
  // The regional dumps use both _field and field spellings for the same table schema.
  return {
    collectedAt: response.collectedAt,
    rows: rows.map(
      (row: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(row).map(([field, value]) => [
            field.replace(/^_/, ""),
            value,
          ]),
        ) as T,
    ),
  };
}
async function loadRegion(http: HttpClient, base: string, jpOnly: boolean) {
  const songs = await readTable<Music>(http, base, "MasterLiveMusic");
  const bands = await readTable<NamedRow>(http, base, "MasterBand");
  const characters = await readTable<NamedRow>(http, base, "MasterCharacter");
  const labels = await readTable<TextRow>(http, base, "MasterText");
  const categories = await readTable<Category>(
    http,
    base,
    "MasterLiveMusicCategory",
  );
  const texts = new Map(labels.rows.map((row) => [row.id, row]));
  const label = (id: Id | undefined) => {
    const row = id === undefined ? undefined : texts.get(id);
    if (jpOnly) return row?.japanese || null;
    return (
      row?.japanese ||
      row?.english ||
      row?.traditionalChinese ||
      row?.simplifiedChinese ||
      row?.korean ||
      null
    );
  };
  return {
    songs,
    bands: new Map(bands.rows.map((row) => [row.id, row.nameTextID])),
    characters: new Map(characters.rows.map((row) => [row.id, row.nameTextID])),
    texts,
    label,
    categories: categories.rows,
  };
}
type Region = Awaited<ReturnType<typeof loadRegion>>;
interface RegionContext {
  tables: Region;
  region: string;
  base: string;
  jpOnly: boolean;
}
function characterCredit(id: Id, tables: Region): PerformerCredit | null {
  const name = tables.label(tables.characters.get(id));
  if (!name) return null;
  return {
    name,
    kind: "person",
    source: sourceReference(
      "moenotes",
      "character:" + id,
      "https://bdon.moe/characters/" + id,
      tables.songs.collectedAt,
    ),
  };
}
function groupCredits(
  song: Music,
  { tables, base }: RegionContext,
): PerformerCredit[] {
  const names = song.bandNameTextID
    ? [tables.label(song.bandNameTextID)]
    : song.bandIDs.map((id) => tables.label(tables.bands.get(id)));
  return names
    .filter((name): name is string => Boolean(name))
    .map((name) => ({
      name,
      kind: "group",
      source: sourceReference(
        "moenotes",
        "band:" + key(name),
        base + "MasterBand.json",
        tables.songs.collectedAt,
      ),
    }));
}
function recordSong(
  song: Music,
  context: RegionContext,
  record: (song: SongEvidence) => void,
  unknownVocal: (source: string, id: Id) => void,
) {
  const { tables, region, jpOnly } = context;
  const title = tables.label(song.titleTextID);
  if (!title) throw new Error("Missing title " + song.id);
  const source = sourceReference(
    "moenotes",
    "music:" + song.id + ":region:" + region,
    "https://bdon.moe/music/" + song.id,
    tables.songs.collectedAt,
  );
  const aliases = jpOnly
    ? []
    : Object.values(tables.texts.get(song.titleTextID) ?? {}).filter(
        (v: unknown): v is string =>
          typeof v === "string" &&
          Boolean(v) &&
          v !== song.titleTextID &&
          v !== title &&
          !/^Music_(Tilte|Title)_\d+$/.test(v),
      );
  const categories = (song.musicCategories ?? []).map((id) =>
    tables.label(
      tables.categories.find((category) => category.id === id)?.textKey,
    ),
  );
  // Only Original is a work type here. J-POP, anime and the other genre labels are kept as source evidence.
  const songType =
    categories.includes("オリジナル") || categories.includes("Original")
      ? "original"
      : null;
  const sourceType = categories.join(",");
  const vocalists = (song.vocalCharacterIDs ?? [])
    .map((id) => characterCredit(id, tables))
    .filter((credit) => credit !== null);
  record({
    title,
    aliases: [...new Set(aliases)],
    performers: groupCredits(song, context),
    vocalists,
    source,
    songType,
    sourceType,
    basis: "source_band_and_vocal_character_credit",
  });
  // Each alternate is a separate selectable performance. Combining them would invent a duet.
  for (const id of song.anotherVocalIDs ?? []) {
    const person = characterCredit(id, tables);
    if (!person) {
      unknownVocal(source.id, id);
      continue;
    }
    record({
      title,
      aliases,
      performers: [person],
      vocalists: [person],
      source: {
        ...source,
        id: source.id + ":another:" + id,
        sourceId: source.sourceId + ":another:" + id,
      },
      songType,
      sourceType,
      basis: "explicit_alternate_vocal",
    });
  }
}
interface MoenotesRun {
  counts: BandoriCollectionReport["sourceCounts"];
  record(song: SongEvidence): void;
  unknownVocal(source: string, id: Id): void;
  attempt(stage: string, url: string, work: () => Promise<void>): Promise<void>;
}
export async function collectMoenotes(
  http: HttpClient,
  jpOnly: boolean,
  { counts, record, unknownVocal, attempt }: MoenotesRun,
) {
  await http.verifyPolicy("https://bdon.moe");
  await http.verifyPolicy(origin);
  const { data } = await http.request<{
    regions: Record<string, { path: string }>;
  }>(moenotesIndex);
  const seen = new Set<Id>();
  const regionCounts: Record<string, number> = {};
  counts.moenotesRegions = regionCounts;
  if (jpOnly && !data.regions.jp)
    throw new Error("Moenotes JP directory is missing");
  for (const [region, entry] of Object.entries(data.regions)) {
    if (jpOnly && region !== "jp") continue;
    const base = origin + entry.path;
    await attempt("moenotes:" + region, base, async () => {
      const tables = await loadRegion(http, base, jpOnly);
      regionCounts[region] = tables.songs.rows.length;
      for (const song of tables.songs.rows) {
        seen.add(song.id);
        recordSong(
          song,
          { tables, region, base, jpOnly },
          record,
          unknownVocal,
        );
      }
    });
  }
  counts.moenotes = seen.size;
}
