import { createPool } from "../infra/db/database.js";
import { readLibrary } from "../modules/library/read.js";
import { saveLibraryChanges } from "../modules/library/write.js";
import { collectionWeightChanges } from "../domains/resources/collection-weights.js";

export async function main(args: readonly string[]) {
  const pool = createPool();
  try {
    const current = (await readLibrary(pool))!;
    const plan = await collectionWeightChanges(current.data.videos);
    const apply = args.includes("--apply");
    if (apply && plan.changes.length)
      await saveLibraryChanges(pool, plan.changes);
    console.log(
      JSON.stringify({
        applied: apply,
        collections: plan.collections,
        updated: plan.changes.length,
        failures: plan.failures,
        weights: plan.changes.map((change) => ({
          id: change.id,
          weight: change.fields[0].after.value,
        })),
      }),
    );
    if (plan.failures.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
if (import.meta.main) await main(process.argv.slice(2));
