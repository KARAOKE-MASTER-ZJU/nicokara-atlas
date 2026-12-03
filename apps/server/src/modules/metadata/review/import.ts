import { readFile, writeFile } from "node:fs/promises";
import { createPool, transaction } from "@/infra/db/database.js";
import { storeCatalog } from "@/modules/metadata/storage/import-catalog.js";
import { previewLibrary } from "@/modules/metadata/reconcile/preview-library.js";
import { validateCatalog } from "@/modules/metadata/catalog.js";

export async function main(args: readonly string[]) {
  const value = (name: string) =>
    args
      .find((a) => a.startsWith(`--${name}=`))
      ?.split("=")
      .slice(1)
      .join("=");
  const catalog = JSON.parse(
    await readFile(
      value("catalog") || "outputs/song-metadata/catalog.json",
      "utf8",
    ),
  );
  validateCatalog(catalog);
  if (value("library")) {
    const library = JSON.parse(await readFile(value("library")!, "utf8"));
    await writeFile(
      value("preview") || "outputs/song-metadata/library-preview.json",
      JSON.stringify(previewLibrary(catalog, library), null, 2),
    );
  } else if (args.includes("--apply")) {
    const pool = createPool();
    try {
      console.log(
        await transaction(pool, (client) => storeCatalog(client, catalog)),
      );
    } finally {
      await pool.end();
    }
  } else
    console.log({
      mode: "validate-only",
      tracks: catalog.tracks.length,
      versions: catalog.versions.length,
    });
}

if (import.meta.main) await main(process.argv.slice(2));
