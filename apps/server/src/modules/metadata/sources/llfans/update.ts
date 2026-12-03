import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Pool } from "pg";
import { sourceTrack } from "@atlas/shared/rules/import-review";
import { createPool, transaction } from "@/infra/db/database.js";
import { metadataEntrypoint, resolveRuntimePaths } from "@/runtime-paths.js";
import { storeCatalog } from "@/modules/metadata/storage/import-catalog.js";
import { readLibraryData } from "@/modules/library/repository.js";
import { hasSourceId } from "@/modules/metadata/reconcile/merge.js";
import { bindSources } from "@/modules/metadata/reconcile/references.js";
import type {
  ArtistDictionary,
  GraphQLResponse,
  SourceSong,
} from "./graphql.js";
import type { DownloadReport } from "./download.js";
import { selectLlFans } from "./selection.js";
import { importLlFansLibrary } from "./library.js";

type Selection = ReturnType<typeof selectLlFans>;
// LL-Fans 更新任务执行报告
interface UpdateReport {
  startedAt: string;
  status: string;
  rule: string;
  finishedAt?: string;
  elapsedSeconds?: number;
  error?: string;
  apiTotal?: number;
  fetchedSongs?: number;
  fetchedVersions?: number;
  selectedSongs?: number;
  libraryImport?: Awaited<ReturnType<typeof importLlFansLibrary>>;
  metadataImport?: Awaited<ReturnType<typeof storeCatalog>>;
  reviews?: Selection["reviews"];
}

/**
 * 启动子进程执行 LL-Fans 全量强制刷新下载
 * @param root 快照输出目录
 */
function downloadFresh(root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [metadataEntrypoint("llfans-download"), "--refresh"],
      {
        stdio: "inherit",
        env: { ...process.env, LLFANS_OUT: root },
      },
    );
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error("Download failed (" + code + "); online library unchanged"),
        );
    });
  });
}

/**
 * 读取最新下载的歌曲与艺人字典快照，校验分页完整后执行默认选版
 * @param root 快照输出目录
 * @returns 下载报告、选版结果与实际抓回曲目数
 */
async function readSelection(root: string) {
  const read = async <T>(name: string): Promise<T> =>
    JSON.parse(await readFile(join(root, name + ".json"), "utf8"));
  const download = await read<DownloadReport & { finishedAt: string }>(
    "download-report",
  );
  const songs = await read<SourceSong[]>("songs.raw");
  const dictionary =
    await read<GraphQLResponse<ArtistDictionary>>("artists.raw");
  // 分页未完成或曲数与 API 总数不一致时中止入库，防止残缺数据污染曲库
  if (!download.downloadComplete || songs.length !== download.apiTotal)
    throw Error("Incomplete pagination; database unchanged");
  const selection = selectLlFans(songs, dictionary.data, download.finishedAt);
  if (!selection.selected.length)
    throw Error("No named vocal versions; database unchanged");
  return { download, selection, fetchedSongs: songs.length };
}

/**
 * 在单个数据库事务中依次更新主曲库、元数据表及来源实体绑定关系
 * @param pool PostgreSQL 连接池
 * @param selection 本次选版结果与目录
 * @param run 更新报告对象（原地写入子步骤结果）
 */
async function importSelection(
  pool: Pool,
  selection: Selection,
  run: UpdateReport,
) {
  return transaction(pool, async (client) => {
    // 必须先导入主曲库再覆写 metadata_entities，以便在对比时读到上次同步的旧来源署名
    run.libraryImport = await importLlFansLibrary(client, selection.selected);
    run.metadataImport = await storeCatalog(client, selection.catalog);
    // 将本次写入的来源曲目与版本 ID 绑定到最新曲库实体（兼容 BigBang 等合并后的主 ID）
    const library = await readLibraryData(client);
    if (!library) throw new Error("Missing production library");
    for (const song of selection.selected) {
      const trackId = "llfans:track:" + song.song_id;
      const versionId = "llfans:selected:" + song.song_id;
      const track = sourceTrack(library, trackId);
      const version = library.versions.find((item) =>
        hasSourceId(item, versionId),
      );
      await bindSources(client, [
        { sourceId: trackId, libraryId: track?.id ?? null },
        {
          sourceId: "llfans:version:" + song.version_id,
          libraryId: version?.id ?? null,
        },
      ]);
    }
  });
}

/**
 * CLI 入口：获取咨询锁后串行执行 LL-Fans 下载、选版、建表检查与事务入库
 * @param args 命令行参数（未使用）
 */
export async function main(args: readonly string[]) {
  void args;
  const root = process.env.LLFANS_OUT || "outputs/llfans";
  const start = performance.now();
  await mkdir(root, { recursive: true });
  const pool = createPool();
  const lock = await pool.connect();
  const run: UpdateReport = {
    startedAt: new Date().toISOString(),
    status: "running",
    rule: "user_requested_smallest_version_id",
  };
  const write = (name: string, value: unknown) =>
    writeFile(
      join(root, name + ".json"),
      JSON.stringify(value, null, 2) + "\n",
    );
  try {
    // 使用 PostgreSQL 咨询锁防止并发执行多个 LL-Fans 更新任务
    const { rows } = await lock.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(73311,8) AS locked",
    );
    if (!rows[0].locked) throw Error("LL-Fans updater already running");
    await write("latest-run", run);
    // 下载最新快照、执行选版并落盘中间产物
    await downloadFresh(root);
    const { download, selection, fetchedSongs } = await readSelection(root);
    await write("songs-selected-by-id", selection.selected);
    await write("catalog-by-id", selection.catalog);
    // 确保元数据表结构存在并执行事务入库
    await pool.query(
      await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
    );
    await importSelection(pool, selection, run);
    Object.assign(run, {
      apiTotal: download.apiTotal,
      fetchedSongs,
      fetchedVersions: download.fetchedVersions,
      selectedSongs: selection.selected.length,
      reviews: selection.reviews,
      status: "success",
    });
  } catch (error) {
    run.status = "failed";
    run.error = (error as Error).message;
    process.exitCode = 1;
    console.error(run.error);
  } finally {
    run.finishedAt = new Date().toISOString();
    run.elapsedSeconds = (performance.now() - start) / 1000;
    try {
      await write("latest-run", run);
    } finally {
      try {
        await lock.query("SELECT pg_advisory_unlock(73311,8)");
      } finally {
        lock.release();
        await pool.end();
      }
    }
    console.log(JSON.stringify(run));
  }
}

if (import.meta.main) await main(process.argv.slice(2));
