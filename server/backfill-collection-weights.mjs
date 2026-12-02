import {createPool} from './dist/db/database.js';
import {readLibrary, saveLibraryChanges} from './dist/domains/library/service.js';
import {collectionWeightChanges} from './dist/domains/resources/collection-weights.js';
const pool = createPool();
try {
  const current = await readLibrary(pool);
  const plan = await collectionWeightChanges(current.data.videos);
  const apply = process.argv.includes('--apply');
  if (apply && plan.changes.length) await saveLibraryChanges(pool,plan.changes);
  console.log(JSON.stringify({applied:apply,collections:plan.collections,updated:plan.changes.length,failures:plan.failures,weights:plan.changes.map(change=>({id:change.id,weight:change.fields[0].after.value}))}));
  if (plan.failures.length) process.exitCode = 1;
} finally { await pool.end(); }
