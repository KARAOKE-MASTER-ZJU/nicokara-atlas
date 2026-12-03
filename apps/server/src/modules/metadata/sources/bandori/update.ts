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

async function refreshOriginals() {
  // The collector exits nonzero on source failure or disappearance requiring review.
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
/** 先保存来源目录，再更新原创和翻唱曲库。三步各自提交，后一步失败时，前面已经入库的数据仍然有效。 */
export async function main() {
  const outputRoot = process.env.BANDORI_OUTPUT_ROOT || "outputs";
  await refreshOriginals();
  const { catalog, full } = await readVerifiedCatalogs(outputRoot);
  // Resolve outside the database transaction. Unavailable/ambiguous evidence leaves placeholders.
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
    // The metadata sidecar, originals and covers are separate checkpoints. A rejected cover
    // leaves published originals available. Stable IDs let the next run replay completed phases.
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
