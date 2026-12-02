import { resolveRuntimePaths } from "../runtime-paths.js";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createPool, transaction } from "../infra/db/database.js";
import { importMetadata } from "../domains/metadata/metadata.js";
import { importFujiLibrary } from "../domains/metadata/fuji-library.js";
import { atomicJson } from "../modules/metadata/collection/snapshot-files.js";
import { sync } from "./fuji-song-sync.js";
export async function main(args: readonly string[]) {
  const out = resolve(process.env.FUJI_OUT ?? "outputs/idolmaster-originals");
  await mkdir(out, { recursive: true });
  const pool = createPool(),
    lock = await pool.connect(),
    started = Date.now(),
    run: {
      startedAt: string;
      status: string;
      download?: Awaited<ReturnType<typeof sync>>["report"];
      libraryImport?: Awaited<ReturnType<typeof importFujiLibrary>>;
      metadataImport?: Awaited<ReturnType<typeof importMetadata>>;
      retained?: number;
      error?: string;
      finishedAt?: string;
      elapsedSeconds?: number;
    } = { startedAt: new Date().toISOString(), status: "running" };
  try {
    if (
      !(await lock.query("SELECT pg_try_advisory_lock(73311,9) AS locked"))
        .rows[0].locked
    )
      throw Error("Fuji updater already running");
    await atomicJson(join(out, "latest-run.json"), run);
    const result = await sync({
      out,
      mode: args.includes("--full") ? "full" : "incremental",
    });
    run.download = result.report;
    const previous = JSON.parse(
      await readFile(join(out, "last-success.json"), "utf8").catch(
        () => "null",
      ),
    );
    if (previous && result.songs.length < previous.retained * 0.9)
      throw Error(
        "Unexpected source shrinkage >10%; review required, production unchanged",
      );
    await pool.query(
      await readFile(resolveRuntimePaths().metadataSchema, "utf8"),
    );
    await transaction(pool, async (client) => {
      run.libraryImport = await importFujiLibrary(client, result.songs);
      run.metadataImport = await importMetadata(pool, result.catalog, client);
    });
    run.status = "success";
    run.retained = result.songs.length;
    await atomicJson(join(out, "last-success.json"), run);
  } catch (e) {
    run.status = "failed";
    run.error = (e as Error).message;
    process.exitCode = 1;
    console.error((e as Error).stack);
  } finally {
    run.finishedAt = new Date().toISOString();
    run.elapsedSeconds = (Date.now() - started) / 1000;
    await atomicJson(join(out, "latest-run.json"), run);
    await atomicJson(join(out, `run-${Date.now()}.json`), run);
    await lock.query("SELECT pg_advisory_unlock(73311,9)");
    lock.release();
    await pool.end();
    console.log(JSON.stringify(run));
  }
}

if (import.meta.main) await main(process.argv.slice(2));
