import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Pool } from "pg";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { createPool, transaction } from "@/infra/db/database.js";
import { storeCatalog } from "@/modules/metadata/storage/import-catalog.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import { importFujiLibrary } from "./library.js";
import { sync } from "./sync.js";

// Fuji 更新任务执行报告
interface UpdateRun {
  startedAt: string;
  status: "running" | "failed" | "success";
  download?: Awaited<ReturnType<typeof sync>>["report"];
  libraryImport?: Awaited<ReturnType<typeof importFujiLibrary>>;
  metadataImport?: Awaited<ReturnType<typeof storeCatalog>>;
  retained?: number;
  error?: string;
  finishedAt?: string;
  elapsedSeconds?: number;
}

/**
 * 执行 Fuji 同步、校验曲目数收缩阈值（>10% 拒绝写库），并在同一事务内提交主曲库与元数据目录
 * @param pool PostgreSQL 连接池
 * @param out Fuji 输出目录
 * @param full 是否全量刷新
 * @param run 更新报告对象（原地写入子步骤结果）
 */
async function importSelection(
  pool: Pool,
  out: string,
  full: boolean,
  run: UpdateRun,
) {
  const result = await sync({ out, mode: full ? "full" : "incremental" });
  run.download = result.report;
  // 对比上次成功入库曲数：若本次骤减超过 10%，拒绝写库等待人工排查
  const previous: { retained: number } | null = JSON.parse(
    await readFile(join(out, "last-success.json"), "utf8").catch(() => "null"),
  );
  if (previous && result.songs.length < previous.retained * 0.9)
    throw Error(
      "Unexpected source shrinkage >10%; review required, production unchanged",
    );
  // 确保元数据表结构存在后，在单事务中先更新主曲库（依赖上次元数据快照）再覆写元数据目录
  await pool.query(
    await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
  );
  await transaction(pool, async (client) => {
    run.libraryImport = await importFujiLibrary(client, result.songs);
    run.metadataImport = await storeCatalog(client, result.catalog);
  });
  run.status = "success";
  run.retained = result.songs.length;
  await atomicJson(join(out, "last-success.json"), run);
}

/**
 * CLI 入口：获取 PostgreSQL 咨询锁后执行 Fuji 同步入库并写出运行日志
 * @param args 命令行参数（支持 --full 触发全量刷新）
 */
export async function main(args: readonly string[]) {
  const out = resolve(process.env.FUJI_OUT ?? "outputs/idolmaster-originals");
  await mkdir(out, { recursive: true });
  const pool = createPool();
  const lock = await pool.connect();
  const started = Date.now();
  const run: UpdateRun = {
    startedAt: new Date().toISOString(),
    status: "running",
  };
  try {
    // 加咨询锁避免并发运行多个 Fuji 更新任务
    if (
      !(await lock.query("SELECT pg_try_advisory_lock(73311,9) AS locked"))
        .rows[0].locked
    )
      throw Error("Fuji updater already running");
    await atomicJson(join(out, "latest-run.json"), run);
    await importSelection(pool, out, args.includes("--full"), run);
  } catch (error) {
    run.status = "failed";
    run.error = (error as Error).message;
    process.exitCode = 1;
    console.error((error as Error).stack);
  } finally {
    run.finishedAt = new Date().toISOString();
    run.elapsedSeconds = (Date.now() - started) / 1000;
    await atomicJson(join(out, "latest-run.json"), run);
    await atomicJson(join(out, "run-" + Date.now() + ".json"), run);
    await lock.query("SELECT pg_advisory_unlock(73311,9)");
    lock.release();
    await pool.end();
    console.log(JSON.stringify(run));
  }
}
if (import.meta.main) await main(process.argv.slice(2));
