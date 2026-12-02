import {resolveRuntimePaths} from '#atlas-server/dist/runtime-paths.js';
import {spawn} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {createPool} from '#atlas-server/dist/db/database.js';
import {importMetadata} from '#atlas-server/dist/domains/metadata/metadata.js';
import {importMetadataLibrary} from '#atlas-server/dist/domains/metadata/metadata-library.js';
import {importBandoriCoversLibrary} from '#atlas-server/dist/domains/metadata/bandori-covers.js';
import {collectMoegirlBandori} from './moegirl-bandori.mjs';
import {atomicJson} from './http.mjs';

const outputRoot=process.env.BANDORI_OUTPUT_ROOT||'outputs';
// The collector exits nonzero on source failure or disappearance requiring review.
await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['scripts/metadata/bandori-original-sync.mjs'],{stdio:'inherit'});
  child.on('error',reject);
  child.on('exit',code=>code===0?resolve():reject(new Error(`Sync failed (${code}); database unchanged`)));
});
const run=JSON.parse(await readFile(outputRoot+'/bang-dream-originals/latest-run.json','utf8'));
if(run.status!=='success'||run.region!=='jp')throw new Error('No successful JP refresh; database unchanged');
const catalog=JSON.parse(await readFile(outputRoot+'/bang-dream-originals/catalog.json','utf8'));
const full=JSON.parse(await readFile(outputRoot+'/bang-dream-jp/catalog.json','utf8'));
const collection=JSON.parse(await readFile(outputRoot+'/bang-dream-jp/report.json','utf8'));
if(collection.region!=='jp'||collection.failures.length||collection.collectedAt!==run.sourceSnapshotAt)throw new Error('Incomplete or mismatched full source refresh');
// Resolve outside the database transaction. Unavailable/ambiguous evidence leaves placeholders.
const originalCredits=await collectMoegirlBandori(outputRoot+'/moegirl-bandori/http');
await atomicJson(outputRoot+'/bang-dream-originals/moegirl-original-credits.json',originalCredits);
const pool=createPool();
try {
  await pool.query(await readFile(resolveRuntimePaths().metadataSchema,'utf8'));
  console.log(JSON.stringify({databaseImport:await importMetadata(pool,catalog)}));
  console.log(JSON.stringify({songLibraryImport:await importMetadataLibrary(pool,catalog)}));
  const coverLibraryImport=await importBandoriCoversLibrary(pool,full,originalCredits);
  await writeFile(outputRoot+'/bang-dream-originals/cover-import-review.json',JSON.stringify({at:new Date().toISOString(),...coverLibraryImport},null,2));
  console.log(JSON.stringify({coverLibraryImport}));
} finally {await pool.end();}
