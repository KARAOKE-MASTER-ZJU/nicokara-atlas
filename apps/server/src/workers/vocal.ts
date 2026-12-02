import { mkdir } from "node:fs/promises";
import { createPool } from "../infra/db/database.js";
import { work } from "../domains/vocal/config.js";
import * as repository from "../domains/vocal/repository.js";
import { runVocalQueue } from "../domains/vocal/runner.js";
import { Model } from "../domains/vocal/python-model.js";
import { resolveRuntimePaths } from "../runtime-paths.js";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function main(_args: readonly string[]) {
  const { vocalEntrypoint } = resolveRuntimePaths();
  const shutdown = new AbortController();
  for (const name of ["SIGTERM", "SIGINT"] as const)
    process.once(name, () => shutdown.abort());
  await mkdir(work, { recursive: true });
  const pool = createPool();
  await repository.ensureVocalSchema(pool);
  while (!shutdown.signal.aborted) {
    try {
      await runVocalQueue(pool, {
        signal: shutdown.signal,
        modelFactory: () => new Model(vocalEntrypoint),
      });
    } catch (error) {
      console.error("Vocal worker:", (error as Error).message);
    }
    if (!shutdown.signal.aborted) await sleep(5000);
  }
  await pool.end();
}

if (import.meta.main) await main(process.argv.slice(2));
