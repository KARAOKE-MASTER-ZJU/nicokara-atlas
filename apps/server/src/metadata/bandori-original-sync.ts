import { mkdir, open, unlink, writeFile, rename } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { metadataEntrypoint, resolveRuntimePaths } from "../runtime-paths.js";
import type { MetadataCatalog } from "../domains/metadata/catalog.js";
import type { BandoriCollectionReport } from "./bandori-full.js";
import {
  atomicJson,
  readJson,
} from "../modules/metadata/collection/snapshot-files.js";
import {
  originalCatalog,
  reconcileIds,
  originalDelta,
} from "./bandori-original-model.js";
import { validateCatalog } from "../domains/metadata/metadata.js";
import {
  cleanedOriginalRows,
  excludeTaggedBandoriTracks,
} from "../domains/metadata/rules/bandori-title.js";

interface SyncReport {
  runAt: string;
  timezone: string;
  region: string;
  acceptedScopeChange: boolean;
  mode: string;
  sourceSnapshotAt: string;
  sourceCounts: BandoriCollectionReport["sourceCounts"];
  failures: BandoriCollectionReport["failures"];
  status: string;
  keptLastSuccessfulCatalog?: boolean;
  reason?: string;
  originalTracksBeforeExclusion?: number;
  excludedTaggedTracks?: number;
  tracks?: number;
  versions?: number;
  unknownSinger?: number;
  cleanedRows?: number;
  delta?: ReturnType<typeof originalDelta>;
  byGroup?: { name: string; versions: number }[];
}

export async function main(args: readonly string[]) {
  const workspace = resolveRuntimePaths().root;
  const outputRoot =
    process.env.BANDORI_OUTPUT_ROOT || join(workspace, "outputs");
  const out = join(outputRoot, "bang-dream-originals");
  await mkdir(join(out, "runs"), { recursive: true });
  const lockPath = join(out, "sync.lock");
  let lock;
  try {
    lock = await open(lockPath, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(
        "Another sync is running, or an interrupted run left sync.lock; inspect the recorded PID before removing it",
        { cause: e },
      );
    throw e;
  }
  await lock.writeFile(
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
  );
  try {
    const runAt = new Date().toISOString(),
      runId = runAt.replace(/[:.]/g, "-");
    if (!args.includes("--from-snapshot"))
      await new Promise<void>((ok, fail) => {
        const child = spawn(
          process.execPath,
          [metadataEntrypoint("bandori-full"), "--refresh", "--jp-only"],
          {
            cwd: workspace,
            stdio: "inherit",
          },
        );
        child.on("error", fail);
        child.on("exit", (code) =>
          code === 0 ? ok() : fail(new Error(`Collector exited ${code}`)),
        );
      });
    const full = await readJson<MetadataCatalog | null>(
      join(outputRoot, "bang-dream-jp/catalog.json"),
      null,
    );
    const collection = await readJson<BandoriCollectionReport | null>(
      join(outputRoot, "bang-dream-jp/report.json"),
      null,
    );
    if (!full || !collection || collection.region !== "jp")
      throw new Error("Missing verified JP source snapshot");
    const previous = excludeTaggedBandoriTracks(
      await readJson<MetadataCatalog>(join(out, "catalog.json"), {
        ...full,
        tracks: [],
        versions: [],
        performers: [],
        reviews: [],
      }),
    ).catalog;
    const original = originalCatalog(full);
    const { catalog: candidate, excluded } =
      excludeTaggedBandoriTracks(original);
    const run: SyncReport = {
      runAt,
      timezone: "Asia/Shanghai",
      region: "jp",
      acceptedScopeChange: args.includes("--accept-scope-change"),
      mode: args.includes("--from-snapshot")
        ? "snapshot_baseline"
        : "fresh_revalidation",
      sourceSnapshotAt: collection.collectedAt,
      sourceCounts: collection.sourceCounts,
      failures: collection.failures,
      status: "pending",
    };
    await atomicJson(join(out, "candidate.json"), candidate);
    if (collection.failures.length) {
      run.status = "failed_source_refresh";
      run.keptLastSuccessfulCatalog = true;
    } else {
      try {
        const incoming = reconcileIds(candidate, previous, {
          allowScopeChange: run.acceptedScopeChange,
        });
        validateCatalog(incoming);
        const delta = originalDelta(previous, incoming);
        // An empty or unexpectedly disappearing directory needs review; never silently erase it.
        if (
          !incoming.tracks.length ||
          (delta.noLongerConfirmed.length && !run.acceptedScopeChange)
        ) {
          run.status = "requires_review";
          run.delta = delta;
          run.keptLastSuccessfulCatalog = true;
        } else {
          const cleaned = cleanedOriginalRows(incoming);
          const rows = cleaned.rows.map((r) => [
            r.project,
            r.title,
            r.singerDisplay,
            "原创",
            r.sources.map((s) => s.url).join(" | "),
          ]);
          await writeFile(
            join(out, "songs-summary.csv.tmp"),
            "\uFEFF" +
              [["企划", "歌曲名称", "歌手／组合", "类型", "来源"], ...rows]
                .map((r) =>
                  r
                    .map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`)
                    .join(","),
                )
                .join("\r\n"),
          );
          await atomicJson(
            join(out, "runs", `${runId}-catalog.json`),
            incoming,
          );
          await rename(
            join(out, "songs-summary.csv.tmp"),
            join(out, "songs-summary.csv"),
          );
          await atomicJson(join(out, "catalog.json"), incoming);
          await atomicJson(join(out, "cleaned-summary.json"), cleaned);
          await atomicJson(join(out, "excluded-tagged.json"), excluded);
          run.originalTracksBeforeExclusion = original.tracks.length;
          run.excludedTaggedTracks = excluded.length;
          run.status = "success";
          run.delta = delta;
          run.tracks = incoming.tracks.length;
          run.versions = incoming.versions.length;
          run.unknownSinger = incoming.tracks.filter(
            (t) => !incoming.versions.some((v) => v.trackId === t.id),
          ).length;
          run.cleanedRows = rows.length;
          run.byGroup = incoming.performers
            .filter((p) => p.kind === "group")
            .map((p) => ({
              name: p.name,
              versions: incoming.versions.filter((v) =>
                v.performerIds.includes(p.id),
              ).length,
            }));
        }
      } catch (e) {
        run.status = "requires_review";
        run.reason = (e as Error).message;
        run.keptLastSuccessfulCatalog = true;
      }
    }
    await atomicJson(join(out, "runs", `${runId}.json`), run);
    await atomicJson(join(out, "latest-run.json"), run);
    console.log(
      JSON.stringify(
        {
          ...run,
          byGroup: undefined,
          delta: run.delta
            ? Object.fromEntries(
                Object.entries(run.delta).map(([k, v]) => [k, v.length]),
              )
            : undefined,
        },
        null,
        2,
      ),
    );
    if (run.status !== "success") process.exitCode = 1;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
