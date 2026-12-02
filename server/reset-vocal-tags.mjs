import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createPool} from './dist/db/database.js';
import {readLibrary, saveLibrary} from './dist/domains/library/service.js';
import {resetVocalTags} from '../scripts/maintenance/reset-vocal-tags.mjs';
const pool=createPool();
try {
  const current=await readLibrary(pool);
  const backup=process.argv[2];
  fs.writeFileSync(backup,JSON.stringify(current),{flag:'wx',mode:0o600});
  const data=resetVocalTags(current.data);
  assert.equal(data.videos.length,current.data.videos.length);
  const strip=v=>({...v,tagIds:v.tagIds.filter(id=>!['on','off','vocal-unmarked','custom-vocal-conflict-temp'].includes(id))});
  assert.deepEqual(data.videos.map(strip),current.data.videos.map(strip));
  assert.deepEqual(resetVocalTags(data),data);
  for(const v of data.videos)assert.equal(v.tagIds.filter(id=>['on','off','vocal-unmarked'].includes(id)).length,1);
  const saved=await saveLibrary(pool,data,current.version);
  const verified=await readLibrary(pool);
  assert.equal(verified.version,saved.version);
  assert.deepEqual(verified.data.videos,saved.data.videos);
  const counts=Object.fromEntries(['on','off','vocal-unmarked'].map(id=>[id,verified.data.videos.filter(v=>v.tagIds.includes(id)).length]));
  console.log(JSON.stringify({backup,total:data.videos.length,changed:data.videos.filter((v,i)=>JSON.stringify(v.tagIds)!==JSON.stringify(current.data.videos[i].tagIds)).length,counts,version:saved.version}));
} finally {await pool.end();}
