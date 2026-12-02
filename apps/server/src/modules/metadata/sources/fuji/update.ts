import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Pool } from "pg";
import { resolveRuntimePaths } from "../../../../runtime-paths.js";
import { createPool, transaction } from "../../../../infra/db/database.js";
import { importMetadata } from "../../../../domains/metadata/metadata.js";
import { atomicJson } from "../../collection/snapshot-files.js";
import { importFujiLibrary } from "./library.js";
import { sync } from "./sync.js";

interface UpdateRun {
  startedAt: string;
  status: "running" | "failed" | "success";
  download?: Awaited<ReturnType<typeof sync>>["report"];
  libraryImport?: Awaited<ReturnType<typeof importFujiLibrary>>;
  metadataImport?: Awaited<ReturnType<typeof importMetadata>>;
  retained?: number;
  error?: string;
  finishedAt?: string;
  elapsedSeconds?: number;
}
async function importSelection(
  pool: Pool,
  out: string,
  full: boolean,
  run: UpdateRun,
) {
  const result = await sync({ out, mode: full ? "full" : "incremental" });
  run.download = result.report;
  const previous: { retained: number } | null = JSON.parse(
    await readFile(join(out, "last-success.json"), "utf8").catch(() => "null"),
  );
  if (previous && result.songs.length < previous.retained * 0.9)
    throw Error(
      "Unexpected source shrinkage >10%; review required, production unchanged",
    );
  await pool.query(
    await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
  );
  // Credits, user references and source metadata must describe the same library revision.
  await transaction(pool, async (client) => {
    run.libraryImport = await importFujiLibrary(client, result.songs);
    run.metadataImport = await importMetadata(pool, result.catalog, client);
  });
  run.status = "success";
  run.retained = result.songs.length;
  await atomicJson(join(out, "last-success.json"), run);
}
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
