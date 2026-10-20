import {createPool} from './db/database.mjs';
import {readLibrary,saveLibraryChanges} from './library/library.mjs';
import {collectionWeightChanges} from './resources/collection-weights.mjs';
const pool = createPool();
try {
  const current = await readLibrary(pool);
  const plan = await collectionWeightChanges(current.data.videos);
  const apply = process.argv.includes('--apply');
  if (apply && plan.changes.length) await saveLibraryChanges(pool,plan.changes);
  console.log(JSON.stringify({applied:apply,collections:plan.collections,updated:plan.changes.length,failures:plan.failures,weights:plan.changes.map(change=>({id:change.id,weight:change.fields[0].after.value}))}));
  if (plan.failures.length) process.exitCode = 1;
} finally { await pool.end(); }
