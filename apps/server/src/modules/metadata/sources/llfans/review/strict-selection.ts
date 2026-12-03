import { readFile, writeFile } from "node:fs/promises";
import { validateCatalog } from "@/modules/metadata/catalog.js";
import type {
  SourceSong,
  ArtistDictionary,
} from "@/modules/metadata/sources/llfans/graphql.js";
import type { DownloadReport } from "@/modules/metadata/sources/llfans/download.js";
import type {
  CoverEvidence,
  Review,
} from "@/modules/metadata/sources/llfans/credits.js";
import { describeSongs } from "@/modules/metadata/sources/llfans/credits.js";
import { toCatalog } from "@/modules/metadata/sources/llfans/selection.js";
const root = "outputs/llfans";
export function cleanSongs(
  songs: SourceSong[],
  dictionary: ArtistDictionary,
  evidence: CoverEvidence = {},
) {
  const { candidates, missing } = describeSongs(songs, dictionary, evidence);
  const records = [];
  const reviews: Review[] = [];
  const excluded = [];
  const merged = [];
  for (const song of candidates) {
    const versions = song.versions;
    for (const v of versions)
      if (v.cover_status === "cover" || v.instrumental)
        excluded.push({
          song_id: v.song_id,
          version_id: v.version_id,
          reason: v.instrumental ? "instrumental" : "cover",
          evidence: v.cover_evidence,
        });
    const vocal = versions.filter(
      (v) => !v.instrumental && v.cover_status !== "cover",
    );
    const reasons = [
      ...new Set(
        vocal.flatMap((v) => [
          ...(v.cover_status === "unknown" ? ["cover_status_unconfirmed"] : []),
          ...v.review_reasons,
          ...(!v.released_on ? ["release_date_unconfirmed"] : []),
        ]),
      ),
    ];
    if (reasons.length) {
      reviews.push({
        song_id: song.song_id,
        title: song.title,
        reasons,
        version_ids: vocal.map((v) => v.version_id),
        source_url: `https://ll-fans.jp/data/song/${song.song_id}`,
      });
      continue;
    }
    vocal.sort(
      (a, b) =>
        Number(b.actual_singer_count) - Number(a.actual_singer_count) ||
        Number(b.source_is_original) - Number(a.source_is_original) ||
        (a.released_on ?? "9999").localeCompare(b.released_on ?? "9999"),
    );
    if (!vocal.length) continue;
    const selected = vocal[0];
    if (
      vocal[1] &&
      selected.actual_singer_count === vocal[1].actual_singer_count &&
      selected.source_is_original === vocal[1].source_is_original &&
      selected.released_on === vocal[1].released_on
    ) {
      reviews.push({
        song_id: song.song_id,
        title: song.title,
        reasons: ["equally_ranked_versions"],
        version_ids: vocal.map((v) => v.version_id),
      });
      continue;
    }
    records.push({
      ...selected,
      selection_basis: {
        grouping:
          "explicit Song.songVersions relationship; never title matching",
        member_count:
          "distinct named cast IDs in exact version artistVariant cast-set",
        ranking: [
          "largest actual singer count",
          "source original release flag",
          "earliest disc release date",
        ],
        discarded_version_ids: vocal.slice(1).map((v) => v.version_id),
      },
    });
    merged.push(
      ...vocal.slice(1).map((v) => ({
        song_id: v.song_id,
        discarded_version_id: v.version_id,
        selected_version_id: selected.version_id,
      })),
    );
  }
  return { records, reviews, excluded, merged, candidates, missing };
}

export async function main(args: readonly string[]) {
  void args;
  const songs: SourceSong[] = JSON.parse(
    await readFile(`${root}/songs.raw.json`, "utf8"),
  );
  const dictionary: ArtistDictionary = JSON.parse(
    await readFile(`${root}/artists.raw.json`, "utf8"),
  ).data;
  const download: DownloadReport & { finishedAt: string } = JSON.parse(
    await readFile(`${root}/download-report.json`, "utf8"),
  );
  if (!download.downloadComplete || songs.length !== download.apiTotal)
    throw Error("Download incomplete; import export refused");
  let evidence = {};
  try {
    evidence = JSON.parse(
      await readFile(`${root}/cover-evidence.json`, "utf8"),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const result = cleanSongs(songs, dictionary, evidence);
  const catalog = toCatalog(
    result.records,
    result.reviews,
    download.finishedAt,
  );
  validateCatalog(catalog);
  for (const [name, data] of Object.entries({
    "songs.import": result.records,
    "pending-review": result.reviews,
    "versions.enriched": result.candidates,
    excluded: result.excluded,
    "merged-versions": result.merged,
    catalog,
  }))
    await writeFile(
      `${root}/${name}.json`,
      JSON.stringify(data, null, 2) + "\n",
    );
  const vocal = result.candidates
    .flatMap((s) => s.versions)
    .filter((v) => !v.instrumental);
  const report = {
    ...download,
    artistVariants: dictionary.artistVariants.length,
    seriesCounts: dictionary.seriesList
      .filter((s) => download.seriesIds.includes(String(s.id)))
      .map((s) => ({
        ...s,
        songs: songs.filter((song) =>
          song.seriesIds.map(String).includes(String(s.id)),
        ).length,
      })),
    selectedSongs: result.records.length,
    excludedCoverVersions: result.excluded.filter((v) => v.reason === "cover")
      .length,
    excludedInstrumentalVersions: result.excluded.filter(
      (v) => v.reason === "instrumental",
    ).length,
    mergedVersions: result.merged.length,
    pendingSongs: result.reviews.length,
    missingFields: result.missing,
    versionReviewReasons: vocal.reduce<Record<string, number>>((o, v) => {
      for (const reason of v.review_reasons) o[reason] = (o[reason] || 0) + 1;
      return o;
    }, {}),
    cleaningComplete: result.reviews.length === 0,
    coverCountKnown: result.missing.coverStatus === 0,
    notice:
      "isOriginal is not a cover flag. Unknown cover status blocks final selection and import. Null version names are preserved; display_name is separately derived.",
  };
  await writeFile(
    `${root}/report.json`,
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
}
if (import.meta.main)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
