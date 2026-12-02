import fs from "node:fs";
import { createPool } from "../infra/db/database.js";
import { readLibrary } from "../modules/library/read.js";
import { saveLibrary } from "../modules/library/write.js";
import { relabelVocals } from "../domains/vocal/maintenance-relabel-vocals.js";

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const current = (await readLibrary(pool))!,
      reference = JSON.parse(fs.readFileSync(args[0], "utf8"));
    const result = relabelVocals(current.data, reference);
    if (args.includes("--apply"))
      await saveLibrary(pool, result.data, current.version);
    fs.writeFileSync(
      "/var/tmp/vocal-relabel-result-20261007.json",
      JSON.stringify(result),
    );
    console.log(
      JSON.stringify({
        applied: args.includes("--apply"),
        changed: result.changes.length,
        conflicts: result.conflicts.length,
      }),
    );
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
