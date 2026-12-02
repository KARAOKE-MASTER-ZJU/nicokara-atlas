import type { MetadataCatalog } from "../domains/metadata/catalog.js";
import type { BandoriCollectionReport } from "./bandori-full.js";
import { metadataEntrypoint, resolveRuntimePaths } from "../runtime-paths.js";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createPool } from "../infra/db/database.js";
import { importMetadata } from "../domains/metadata/metadata.js";
import { importMetadataLibrary } from "../domains/metadata/metadata-library.js";
import { importBandoriCoversLibrary } from "../domains/metadata/bandori-covers.js";
import { collectMoegirlBandori } from "./moegirl-bandori.js";
import { atomicJson } from "../modules/metadata/collection/snapshot-files.js";

export async function main(_args: readonly string[]) {
  void _args;
  const outputRoot = process.env.BANDORI_OUTPUT_ROOT || "outputs";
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
    console.log(
      JSON.stringify({ databaseImport: await importMetadata(pool, catalog) }),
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

if (import.meta.main) await main(process.argv.slice(2));
