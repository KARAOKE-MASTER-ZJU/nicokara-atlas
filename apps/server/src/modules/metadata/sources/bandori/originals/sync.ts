import { mkdir, open, unlink, writeFile, rename } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { metadataEntrypoint, resolveRuntimePaths } from "@/runtime-paths.js";
import type { MetadataCatalog } from "@/modules/metadata/catalog.js";
import type { BandoriCollectionReport } from "@/modules/metadata/sources/bandori/providers/evidence.js";
import {
  atomicJson,
  readJson,
} from "@/modules/metadata/collection/snapshot-files.js";
import { originalCatalog, reconcileIds, originalDelta } from "./catalog.js";
import { validateCatalog } from "@/modules/metadata/catalog.js";
import { cleanedOriginalRows, excludeTaggedBandoriTracks } from "./titles.js";

// 邦邦原创曲同步运行报告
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

/**
 * 通过独占创建锁文件（O_EXCL）防止邦邦原创同步任务并发执行，并写入当前进程 PID
 * @param lockPath 锁文件路径
 * @returns 已打开的锁文件句柄
 */
async function acquireSyncLock(lockPath: string) {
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
  return lock;
}

/**
 * 启动子进程刷新邦邦日服全量目录快照（--refresh --jp-only）
 * @param workspace 工作区根目录
 */
async function refreshJpDirectory(workspace: string) {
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
}

/**
 * 读取最新日服全量快照与上期正式原创目录，过滤带标签后缀/单曲排除项并生成本期候选原创目录
 * @param outputRoot 输出根目录
 * @param out 原创同步输出目录
 * @returns 采集报告、上期目录、排除前原创目录、候选目录及排除明细
 */
async function readSnapshot(outputRoot: string, out: string) {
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
  const { catalog: candidate, excluded } = excludeTaggedBandoriTracks(original);
  return { collection, previous, original, candidate, excluded };
}
type Snapshot = Awaited<ReturnType<typeof readSnapshot>>;

/**
 * 将校验通过的本期原创目录、归档快照、CSV 汇总及排除清单原子发布到输出目录
 * @param out 原创同步输出目录
 * @param runId 本次运行 ID
 * @param incoming 对齐后的本期正式目录
 * @param excluded 本次被排除的曲目明细
 * @returns 导出 CSV 的汇总行数
 */
async function publishOriginals(
  out: string,
  runId: string,
  incoming: MetadataCatalog,
  excluded: Snapshot["excluded"],
) {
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
          r.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(","),
        )
        .join("\r\n"),
  );
  await atomicJson(join(out, "runs", `${runId}-catalog.json`), incoming);
  await rename(
    join(out, "songs-summary.csv.tmp"),
    join(out, "songs-summary.csv"),
  );
  await atomicJson(join(out, "catalog.json"), incoming);
  await atomicJson(join(out, "cleaned-summary.json"), cleaned);
  await atomicJson(join(out, "excluded-tagged.json"), excluded);
  return rows.length;
}

/**
 * 核验本期日服原创候选并与上期对账；遇采集失败、空目录或未经确认的旧曲消失时保留上期正式目录
 * @param out 原创同步输出目录
 * @param runId 本次运行 ID
 * @param snapshot 读取到的快照与上期基线
 * @param run 运行报告对象（原地更新状态与统计）
 */
async function reconcileSnapshot(
  out: string,
  runId: string,
  snapshot: Snapshot,
  run: SyncReport,
) {
  const { collection, candidate, previous, original, excluded } = snapshot;
  await atomicJson(join(out, "candidate.json"), candidate);
  // 上游采集存在失败时直接终止发布，继续沿用上次成功目录
  if (collection.failures.length) {
    run.status = "failed_source_refresh";
    run.keptLastSuccessfulCatalog = true;
    return;
  }
  try {
    // 对齐稳定 ID、校验目录完整性并计算与上期的变更差集
    const incoming = reconcileIds(candidate, previous, {
      allowScopeChange: run.acceptedScopeChange,
    });
    validateCatalog(incoming);
    const delta = originalDelta(previous, incoming);
    // 候选目录为空，或存在未授权的旧曲消失时挂起人工复核，禁止静默清空
    if (
      !incoming.tracks.length ||
      (delta.noLongerConfirmed.length && !run.acceptedScopeChange)
    ) {
      run.status = "requires_review";
      run.delta = delta;
      run.keptLastSuccessfulCatalog = true;
      return;
    }
    // 校验通过后正式发布目录与汇总报告
    const rowCount = await publishOriginals(out, runId, incoming, excluded);
    run.originalTracksBeforeExclusion = original.tracks.length;
    run.excludedTaggedTracks = excluded.length;
    run.status = "success";
    run.delta = delta;
    run.tracks = incoming.tracks.length;
    run.versions = incoming.versions.length;
    run.unknownSinger = incoming.tracks.filter(
      (t) => !incoming.versions.some((v) => v.trackId === t.id),
    ).length;
    run.cleanedRows = rowCount;
    run.byGroup = incoming.performers
      .filter((p) => p.kind === "group")
      .map((p) => ({
        name: p.name,
        versions: incoming.versions.filter((v) => v.performerIds.includes(p.id))
          .length,
      }));
  } catch (error) {
    run.status = "requires_review";
    run.reason = (error as Error).message;
    run.keptLastSuccessfulCatalog = true;
  }
}

async function recordRun(out: string, runId: string, run: SyncReport) {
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
}

/**
 * CLI 入口：加文件锁后执行日服全量刷新（可选跳过）、原创目录对账发布与运行报告归档
 * @param args 命令行参数（支持 --from-snapshot 复用现有快照、--accept-scope-change 允许范围变动）
 */
export async function main(args: readonly string[]) {
  const workspace = resolveRuntimePaths().root;
  const outputRoot =
    process.env.BANDORI_OUTPUT_ROOT || join(workspace, "outputs");
  const out = join(outputRoot, "bang-dream-originals");
  await mkdir(join(out, "runs"), { recursive: true });
  const lockPath = join(out, "sync.lock");
  const lock = await acquireSyncLock(lockPath);
  try {
    const runAt = new Date().toISOString();
    const runId = runAt.replace(/[:.]/g, "-");
    if (!args.includes("--from-snapshot")) await refreshJpDirectory(workspace);
    const snapshot = await readSnapshot(outputRoot, out);
    const { collection } = snapshot;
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
    await reconcileSnapshot(out, runId, snapshot, run);
    await recordRun(out, runId, run);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
