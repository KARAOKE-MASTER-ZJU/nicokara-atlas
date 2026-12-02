import {resolveRuntimePaths} from '#atlas-server/dist/runtime-paths.js';
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {createPool, transaction} from '#atlas-server/dist/db/database.js';
import {importMetadata} from '#atlas-server/dist/domains/metadata/metadata.js';
import {importLlFansLibrary} from '#atlas-server/dist/domains/metadata/llfans-library.js';
import {selectLlFans} from './llfans-select.mjs';
import {findSourceTrack} from '#atlas-server/dist/domains/metadata/import-review.js';
const root=process.env.LLFANS_OUT||'outputs/llfans',start=performance.now();
await mkdir(root,{recursive:true});
const pool=createPool(),lock=await pool.connect(),run={startedAt:new Date().toISOString(),status:'running',rule:'user_requested_smallest_version_id'};
const save=async()=>writeFile(`${root}/latest-run.json`,JSON.stringify(run,null,2)+'\n');
try {
 const locked=(await lock.query('SELECT pg_try_advisory_lock(73311,8) AS locked')).rows[0].locked;
 if(!locked)throw Error('LL-Fans updater already running');
 await save();
 await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/metadata/llfans-download.mjs','--refresh'],{stdio:'inherit',env:{...process.env,LLFANS_OUT:root}});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`Download failed (${code}); online library unchanged`)));});
 const download=JSON.parse(await readFile(`${root}/download-report.json`,'utf8'));
 const songs=JSON.parse(await readFile(`${root}/songs.raw.json`,'utf8')),dictionary=JSON.parse(await readFile(`${root}/artists.raw.json`,'utf8')).data;
 if(!download.downloadComplete||songs.length!==download.apiTotal)throw Error('Incomplete pagination; database unchanged');
 const result=selectLlFans(songs,dictionary,download.finishedAt);
 if(!result.selected.length)throw Error('No named vocal versions; database unchanged');
 await writeFile(`${root}/songs-selected-by-id.json`,JSON.stringify(result.selected,null,2)+'\n');
 await writeFile(`${root}/catalog-by-id.json`,JSON.stringify(result.catalog,null,2)+'\n');
 await pool.query(await readFile(resolveRuntimePaths().metadataSchema,'utf8'));
 // Read previous provenance before updating it, to preserve human overrides.
 await transaction(pool,async client=>{
  run.libraryImport=await importLlFansLibrary(pool,result.selected,client);
  run.metadataImport=await importMetadata(pool,result.catalog,client);
  const library=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0].data;
  for(const r of result.selected){
   const track=findSourceTrack(library,`llfans:track:${r.song_id}`);
   const version=library.versions.find(v=>v.id===`llfans:selected:${r.song_id}`||(v.additionalIds||[]).includes(`llfans:selected:${r.song_id}`));
   await client.query('UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1',[`llfans:track:${r.song_id}`,track?.id??null]);
   await client.query('UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1',[`llfans:version:${r.version_id}`,version?.id??null]);
  }
 });
 run.apiTotal=download.apiTotal;run.fetchedSongs=songs.length;run.fetchedVersions=download.fetchedVersions;run.selectedSongs=result.selected.length;run.reviews=result.reviews;run.status='success';
} catch(e){run.status='failed';run.error=e.message;process.exitCode=1;console.error(e.message);}
finally{run.finishedAt=new Date().toISOString();run.elapsedSeconds=(performance.now()-start)/1000;await save();await lock.query('SELECT pg_advisory_unlock(73311,8)');lock.release();await pool.end();console.log(JSON.stringify(run));}
