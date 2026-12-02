import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createPool, transaction} from '#atlas-server/dist/db/database.js';
import {importFujiLibrary} from '#atlas-server/dist/domains/metadata/fuji-library.js';
import {labels} from '#atlas-server/metadata/fuji-labels.mjs';
const root=process.env.FUJI_OUT??'/var/lib/nicokara-atlas/metadata/idolmaster-originals';
const songs=JSON.parse(await fs.readFile(`${root}/selected-songs.json`,'utf8'));
const pool=createPool();
try{
 const result=await transaction(pool,async client=>{
  // The import locks library_state before changing its source-managed classification tags.
  const before=(await client.query("SELECT data FROM library_state WHERE id='main' FOR UPDATE")).rows[0].data;
  const report=await importFujiLibrary(client,songs);
  const after=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0].data;
  assert.deepEqual(after.videos,before.videos);assert.deepEqual(after.versions,before.versions);
  assert.equal(after.tracks.length,before.tracks.length);
  const series=after.tags.filter(t=>t.id.startsWith('fujiwarahaji:series:'));
  assert.deepEqual(series.map(t=>t.name).sort(),Object.values(labels).sort());
  assert(series.every(t=>t.category==='系列与组合'));assert(!after.tags.some(t=>t.id.startsWith('fujiwarahaji:unit:')));
  for(const s of songs){const t=after.tracks.find(t=>t.id===`fujiwarahaji:music:${s.songId}`);assert.equal(t.tagIds.filter(id=>id.startsWith('fujiwarahaji:series:')).length,1);assert(t.tagIds.includes(`fujiwarahaji:series:${s.musicType}`));}
  return {report,labels:series.map(t=>t.name),preservedVersions:before.versions.length,preservedVideos:before.videos.length};
 });
 await fs.writeFile(`${root}/label-migration.json`,JSON.stringify({at:new Date().toISOString(),...result},null,2));console.log(JSON.stringify(result));
}finally{await pool.end();}
