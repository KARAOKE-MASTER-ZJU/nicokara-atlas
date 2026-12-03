import type { LlSong } from "@/modules/metadata/sources/llfans/library.js";
import {
  libraryDiff,
  writePreview,
  type Stage,
  type Preview,
} from "./preview-report.js";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { mergeFujiLibrary } from "@/modules/metadata/sources/fuji/library.js";
import { mergeLlFansLibrary } from "@/modules/metadata/sources/llfans/library.js";
import { mergeMetadataLibrary } from "@/modules/metadata/storage/library-import.js";
import { appendBandoriCovers } from "@/modules/metadata/sources/bandori/covers/library.js";
import { validateLibrary } from "@/modules/library/model.js";
import { enforceRecordingStatus } from "@/modules/library/tags.js";
import { selectLlFans } from "@/modules/metadata/sources/llfans/selection.js";

import type { LibraryData, LibraryRow } from "@/modules/library/model.js";
import type { FujiSong } from "@/modules/metadata/sources/fuji/types.js";
import type { MetadataCatalog } from "@/modules/metadata/catalog.js";

interface PreviewOptions {
  library: string;
  provenance?: string;
  bandoriRoot?: string;
  llfansRoot?: string;
  fujiRoot?: string;
  out: string;
}
type Prior = { id: string; llfans?: LlSong; fuji?: FujiSong };
const read = async <T>(file: string): Promise<T> =>
  JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));

async function previewBandori(
  data: LibraryData,
  bandoriRoot: string,
): Promise<Preview> {
  const run = await read<{
    status: string;
    region: string;
    sourceSnapshotAt: string;
    mode: string;
    delta: unknown;
  }>(join(bandoriRoot, "bang-dream-originals/latest-run.json"));
  const source = await read<{ failures: unknown[]; collectedAt: string }>(
    join(bandoriRoot, "bang-dream-jp/report.json"),
  );
  if (
    run.status !== "success" ||
    run.region !== "jp" ||
    source.failures.length ||
    source.collectedAt !== run.sourceSnapshotAt
  )
    throw Error("邦多利来源刷新未完整成功，保持曲库不变");
  const catalog = await read<MetadataCatalog>(
    join(bandoriRoot, "bang-dream-originals/catalog.json"),
  );
  const original = mergeMetadataLibrary(data, catalog);
  const covers = appendBandoriCovers(
    original.library,
    await read<MetadataCatalog>(
      join(bandoriRoot, "bang-dream-jp/catalog.json"),
    ),
  );
  enforceRecordingStatus(covers.library);
  return {
    library: validateLibrary(covers.library),
    sourceAt: source.collectedAt,
    mode: run.mode,
    sourceTracks: catalog.tracks.length,
    report: { original: original.report, covers: covers.report },
    reviews: [...original.reviews, ...covers.reviews],
    sourceDelta: run.delta,
  };
}
async function previewLlFans(
  data: LibraryData,
  llfansRoot: string,
  previous: Prior[],
): Promise<Preview> {
  const source = await read<{
    downloadComplete: boolean;
    apiTotal: number;
    finishedAt: string;
  }>(join(llfansRoot, "download-report.json"));
  const songs = await read<Parameters<typeof selectLlFans>[0]>(
    join(llfansRoot, "songs.raw.json"),
  );
  if (!source.downloadComplete || songs.length !== source.apiTotal)
    throw Error("LL-Fans 分页不完整，保持曲库不变");
  const selected = selectLlFans(
    songs,
    (
      await read<{ data: Parameters<typeof selectLlFans>[1] }>(
        join(llfansRoot, "artists.raw.json"),
      )
    ).data,
    source.finishedAt,
  );
  const prior = previous
    .map((item) => item.llfans)
    .filter((v): v is LlSong => Boolean(v));
  if (
    !prior.length &&
    data.tracks.some((t) => t.id.startsWith("llfans:track:"))
  )
    throw Error("已有 LL 曲库必须提供 --provenance，以正确保留人工字段");
  return {
    ...mergeLlFansLibrary(data, selected.selected, prior),
    sourceAt: source.finishedAt,
    mode: "source_snapshot",
    sourceTracks: selected.selected.length,
    reviews: selected.reviews,
    excluded: selected.excluded,
  };
}
async function previewFuji(
  data: LibraryData,
  fujiRoot: string,
  previous: Prior[],
): Promise<Preview> {
  const source = await read<{
    status: string;
    failures: unknown[];
    retained: number;
    at: string;
  }>(join(fujiRoot, "sync-report.json"));
  if (source.status !== "success" || source.failures.length)
    throw Error("偶像大师来源采集未成功，保持曲库不变");
  const songs = await read<FujiSong[]>(join(fujiRoot, "selected-songs.json"));
  if (songs.length !== source.retained) throw Error("偶像大师快照数量不匹配");
  return {
    ...mergeFujiLibrary(
      data,
      songs,
      previous
        .map((item) => item.fuji)
        .filter((v): v is FujiSong => Boolean(v)),
    ),
    sourceAt: source.at,
    mode: "source_snapshot",
    sourceTracks: songs.length,
    reviews: [],
  };
}
export async function previewUpdates({
  library,
  provenance,
  bandoriRoot,
  llfansRoot,
  fujiRoot,
  out,
}: PreviewOptions) {
  const input = await read<Partial<LibraryRow> & Partial<LibraryData>>(library);
  const baseline = validateLibrary(input.data ?? input);
  const previous = provenance ? await read<Prior[]>(provenance) : [];
  let current = structuredClone(baseline);
  const stages: Stage[] = [];
  async function stage(
    name: string,
    operation: (library: LibraryData) => Promise<Preview>,
  ) {
    try {
      const result = await operation(current);
      const diff = libraryDiff(current, result.library);
      const restoredCandidates = diff.tracks.added
        .filter((track) => previous.some((item) => item.id === track.id))
        .map((track) => ({
          id: track.id,
          title: track.title,
          reason:
            "上次已导入来源仍存在，但当前曲库缺失；可能是人工删除，不能当作来源新曲",
        }));
      stages.push({
        name,
        status: "preview",
        ...result,
        diff,
        restoredCandidates,
        library: undefined,
      });
      current = result.library;
    } catch (error) {
      stages.push({ name, status: "failed", error: (error as Error).message });
    }
  }
  if (bandoriRoot)
    await stage("BanG Dream!", (data) => previewBandori(data, bandoriRoot));
  if (llfansRoot)
    await stage("Love Live!", (data) =>
      previewLlFans(data, llfansRoot, previous),
    );
  if (fujiRoot)
    await stage("アイドルマスター", (data) =>
      previewFuji(data, fujiRoot, previous),
    );
  if (!stages.length) throw Error("请指定至少一个来源快照目录");
  const report = {
    generatedAt: new Date().toISOString(),
    baselineVersion: input.version ?? null,
    baseline: resolve(library),
    localOnly: true,
    stages,
    diff: libraryDiff(baseline, current),
  };
  await writePreview(out, current, report);
  return report;
}
export async function main(argv: readonly string[]) {
  const args = Object.fromEntries(
    argv.map((arg) => {
      const at = arg.indexOf("=");
      if (!arg.startsWith("--") || at < 0) throw Error("参数格式：--名称=路径");
      return [arg.slice(2, at), arg.slice(at + 1)];
    }),
  );
  const report = await previewUpdates({
    library: args.library || "tests/fixtures/published-library.json",
    provenance: args.provenance,
    bandoriRoot: args["bandori-root"],
    llfansRoot: args["llfans-root"],
    fujiRoot: args["fuji-root"],
    out: args.out || "outputs/auto-update-preview/result",
  });
  console.log(
    JSON.stringify(
      report.stages.map((stage) => ({
        name: stage.name,
        status: stage.status,
        error: stage.status === "failed" ? stage.error : undefined,
        counts:
          stage.status === "failed"
            ? undefined
            : Object.fromEntries(
                Object.entries(stage.diff).map(([kind, d]) => [
                  kind,
                  {
                    added: d.added.length,
                    updated: d.updated.length,
                    removed: d.removed.length,
                  },
                ]),
              ),
      })),
      null,
      2,
    ),
  );
  if (report.stages.some((stage) => stage.status === "failed"))
    process.exitCode = 1;
}

if (import.meta.main) await main(process.argv.slice(2));
