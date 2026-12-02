import type { LlSong } from "../modules/metadata/sources/llfans/library.js";
import type { LibraryPolicyReport } from "../modules/metadata/reconcile/merge.js";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { mergeFujiLibrary } from "../modules/metadata/sources/fuji/library.js";
import { mergeLlFansLibrary } from "../modules/metadata/sources/llfans/library.js";
import { mergeMetadataLibrary } from "../domains/metadata/metadata-library.js";
import { appendBandoriCovers } from "../domains/metadata/bandori-covers.js";
import { validateLibrary } from "../modules/library/model.js";
import { enforceRecordingStatus } from "../modules/library/tags.js";
import { selectLlFans } from "../modules/metadata/sources/llfans/selection.js";

import type { LibraryData, LibraryRow } from "../modules/library/model.js";
import type { FujiSong } from "../modules/metadata/sources/fuji/types.js";
import type { MetadataCatalog } from "../domains/metadata/catalog.js";

function compareRows<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Map(before.map((row) => [row.id, row]));
  const next = new Set(after.map((row) => row.id));
  const added = after.filter((row) => !old.has(row.id));
  const removed = before.filter((row) => !next.has(row.id));
  const orderOnly: string[] = [];
  const updated = after.flatMap((item) => {
    const prior = old.get(item.id);
    if (!prior) return [];
    const left: Record<string, unknown> = { ...prior },
      right: Record<string, unknown> = { ...item };
    const fields = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].filter((key) => {
      if (JSON.stringify(left[key]) === JSON.stringify(right[key]))
        return false;
      if (key === "tagIds") {
        const priorTags = (left[key] || []) as string[],
          nextTags = (right[key] || []) as string[];
        if (
          JSON.stringify([...priorTags].sort()) ===
          JSON.stringify([...nextTags].sort())
        ) {
          orderOnly.push(item.id);
          return false;
        }
      }
      return true;
    });
    return fields.length
      ? [
          {
            id: item.id,
            title: right.title || right.displayName || right.name || item.id,
            fields: Object.fromEntries(
              fields.map((key) => [
                key,
                { before: left[key] ?? null, after: right[key] ?? null },
              ]),
            ),
          },
        ]
      : [];
  });
  return { added, updated, removed, orderOnly };
}
export function libraryDiff(before: LibraryData, after: LibraryData) {
  return {
    tracks: compareRows(before.tracks, after.tracks),
    versions: compareRows(before.versions, after.versions),
    videos: compareRows(before.videos, after.videos),
    tags: compareRows(before.tags, after.tags),
  };
}
interface PreviewOptions {
  library: string;
  provenance?: string;
  bandoriRoot?: string;
  llfansRoot?: string;
  fujiRoot?: string;
  out: string;
}
interface Preview {
  library: LibraryData;
  sourceAt: string;
  mode: string;
  sourceTracks: number;
  reviews: unknown[];
  report: {
    manualOverrides?: unknown[];
    policy?: LibraryPolicyReport;
    original?: unknown;
    covers?: unknown;
  };
  excluded?: { song_id: string | number; title: string; reason?: string }[];
}
type Stage =
  | { name: string; status: "failed"; error: string }
  | (Omit<Preview, "library"> & {
      name: string;
      status: "preview";
      library: undefined;
      diff: ReturnType<typeof libraryDiff>;
      restoredCandidates: { id: string; title: string; reason: string }[];
    });
export async function previewUpdates({
  library,
  provenance,
  bandoriRoot,
  llfansRoot,
  fujiRoot,
  out,
}: PreviewOptions) {
  const read = async <T>(file: string): Promise<T> =>
    JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  const input = await read<Partial<LibraryRow> & Partial<LibraryData>>(library),
    baseline = validateLibrary(input.data ?? input);
  const previous = provenance
    ? await read<{ id: string; llfans?: LlSong; fuji?: FujiSong }[]>(provenance)
    : [];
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
    await stage("BanG Dream!", async (data) => {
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
    });
  if (llfansRoot)
    await stage("Love Live!", async (data) => {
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
    });
  if (fujiRoot)
    await stage("アイドルマスター", async (data) => {
      const source = await read<{
        status: string;
        failures: unknown[];
        retained: number;
        at: string;
      }>(join(fujiRoot, "sync-report.json"));
      if (source.status !== "success" || source.failures.length)
        throw Error("偶像大师来源采集未成功，保持曲库不变");
      const songs = await read<FujiSong[]>(
        join(fujiRoot, "selected-songs.json"),
      );
      if (songs.length !== source.retained)
        throw Error("偶像大师快照数量不匹配");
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
    });
  if (!stages.length) throw Error("请指定至少一个来源快照目录");
  const report = {
    generatedAt: new Date().toISOString(),
    baselineVersion: input.version ?? null,
    baseline: resolve(library),
    localOnly: true,
    stages,
    diff: libraryDiff(baseline, current),
  };
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, "library-preview.json"),
    JSON.stringify(current, null, 2) + "\n",
  );
  await writeFile(
    join(out, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  const lines = [
    "# 本地曲库自动更新预览",
    "",
    "本报告只读取输入文件，不连接数据库、不发布、不修改浏览器曲库。",
    "",
    `生成时间：${report.generatedAt}；基线版本：${report.baselineVersion ?? "本地文件"}`,
    "",
  ];
  for (const stage of stages) {
    lines.push(`## ${stage.name}`, "");
    if (stage.status === "failed") {
      lines.push(`失败：${stage.error}`, "");
      continue;
    }
    lines.push(
      `来源快照：${stage.sourceAt}；模式：${stage.mode}；候选歌曲：${stage.sourceTracks}`,
      "",
      "| 对象 | 新增 | 修改 | 删除 |",
      "| --- | ---: | ---: | ---: |",
    );
    for (const [kind, delta] of Object.entries(stage.diff))
      lines.push(
        `| ${kind} | ${delta.added.length} | ${delta.updated.length} | ${delta.removed.length} |`,
      );
    lines.push(
      "",
      `待核对：${stage.reviews.length}；人工字段保留记录：${stage.report.manualOverrides?.length ?? 0}；疑似重新加入已删除歌曲：${stage.restoredCandidates.length}`,
      "",
    );
    for (const item of stage.restoredCandidates)
      lines.push(`- 需确认：${item.title}；${item.reason}`);
    for (const item of stage.excluded || [])
      lines.push(
        `- 策略排除：${item.title}（来源ID ${item.song_id}）；${item.reason}`,
      );
    const policy = stage.report.policy;
    if (policy) {
      for (const id of policy.removedTracks)
        lines.push(`- 排除现有歌曲：${id}`);
      for (const mapping of policy.itemRemaps)
        lines.push(`- 合并关联：${mapping.from} → ${mapping.to}`);
    }
    for (const track of stage.diff.tracks.added.slice(0, 20))
      lines.push(`- 新增歌曲：${track.title}（${track.id}）`);
    for (const item of stage.diff.tracks.updated.slice(0, 10))
      lines.push(
        `- 修改歌曲：${item.title}；字段：${Object.keys(item.fields).join("、")}`,
      );
    lines.push("");
  }
  lines.push(
    "完整新增、修改前后字段、删除、来源变化和待核对证据见 `report.json`；合并后曲库见 `library-preview.json`。快照预览不证明来源当前可用，也不表示这些变化已发布。",
    "",
  );
  await writeFile(join(out, "REPORT.md"), lines.join("\n"));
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
