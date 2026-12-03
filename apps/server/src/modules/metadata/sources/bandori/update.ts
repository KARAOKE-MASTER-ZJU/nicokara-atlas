import type { MetadataCatalog } from "@/modules/metadata/catalog.js";
import type { BandoriCollectionReport } from "./providers/evidence.js";
import { metadataEntrypoint, resolveRuntimePaths } from "@/runtime-paths.js";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createPool, transaction } from "@/infra/db/database.js";
import { storeCatalog } from "@/modules/metadata/storage/import-catalog.js";
import { importMetadataLibrary } from "@/modules/metadata/storage/library-import.js";
import { importBandoriCoversLibrary } from "./covers/library.js";
import { collectMoegirlBandori } from "./providers/moegirl.js";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";

/**
 * 启动子进程执行邦邦日服原创曲刷新（来源异常或曲目消失需人工复核时以非零退出）
 */
async function refreshOriginals() {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [metadataEntrypoint("bandori-original-sync")],
      { stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Sync failed (${code}); database unchanged`)),
    );
  });
}

/**
 * 读取并校验本次日服原创目录与全量目录快照（要求采集无失败且快照时间戳一致）
 * @param outputRoot 输出根目录
 * @returns 原创目录 catalog 与全量日服目录 full
 */
async function readVerifiedCatalogs(outputRoot: string) {
  const run: { status: string; region: string; sourceSnapshotAt: string } =
    JSON.parse(
      await readFile(
        outputRoot + "/bang-dream-originals/latest-run.json",
        "utf8",
      ),
    );
  if (run.status !== "success" || run.region !== "jp")
    throw new Error("No successful JP refresh; database unchanged");
  const catalog: MetadataCatalog = JSON.parse(
    await readFile(outputRoot + "/bang-dream-originals/catalog.json", "utf8"),
  );
  const full: MetadataCatalog = JSON.parse(
    await readFile(outputRoot + "/bang-dream-jp/catalog.json", "utf8"),
  );
  const collection: BandoriCollectionReport = JSON.parse(
    await readFile(outputRoot + "/bang-dream-jp/report.json", "utf8"),
  );
  if (
    collection.region !== "jp" ||
    collection.failures.length ||
    collection.collectedAt !== run.sourceSnapshotAt
  )
    throw new Error("Incomplete or mismatched full source refresh");
  return { catalog, full };
}

/**
 * CLI 入口：分三阶段独立提交邦邦更新（1. 元数据副表 -> 2. 原创曲库 -> 3. 翻唱曲库），后步失败不影响已提交数据
 */
export async function main() {
  const outputRoot = process.env.BANDORI_OUTPUT_ROOT || "outputs";
  // 刷新日服原创快照并校验全量快照完整性
  await refreshOriginals();
  const { catalog, full } = await readVerifiedCatalogs(outputRoot);
  // 在数据库事务外抓取萌娘百科翻唱原唱署名（不可用或歧义时仅保留占位，不阻断入库）
  const originalCredits = await collectMoegirlBandori(
    outputRoot + "/moegirl-bandori/http",
  );
  await atomicJson(
    outputRoot + "/bang-dream-originals/moegirl-original-credits.json",
    originalCredits,
  );
  const pool = createPool();
  try {
    await pool.query(
      await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
    );
    // 分阶段独立提交：元数据表、原创曲库、翻唱曲库互为检查点；靠稳定 ID 支持重跑幂等续传
    console.log(
      JSON.stringify({
        databaseImport: await transaction(pool, (client) =>
          storeCatalog(client, catalog),
        ),
      }),
    );
    console.log(
      JSON.stringify({
        songLibraryImport: await importMetadataLibrary(pool, catalog),
      }),
    );
    const coverLibraryImport = await importBandoriCoversLibrary(
      pool,
      full,
      originalCredits,
    );
    await writeFile(
      outputRoot + "/bang-dream-originals/cover-import-review.json",
      JSON.stringify(
        { at: new Date().toISOString(), ...coverLibraryImport },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ coverLibraryImport }));
  } finally {
    await pool.end();
  }
}

if (import.meta.main) await main();
