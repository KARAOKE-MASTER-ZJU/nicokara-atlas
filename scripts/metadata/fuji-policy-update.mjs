import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createPool, transaction} from '#atlas-server/dist/db/database.js';
import {applyFujiLibraryPolicy} from '#atlas-server/dist/domains/metadata/fuji-library-policy.js';
import {validateLibrary} from '#atlas-server/dist/domains/library/model.js';
import {saveHistorySnapshot} from '#atlas-server/dist/domains/library/history.js';
const pool=createPool(),apply=process.argv.includes('--apply'),out=resolve(process.env.FUJI_POLICY_BACKUP_OUT??'outputs/fuji-policy-backups');
try{
 const result=await transaction(pool,async client=>{
  const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
  const data=structuredClone(current.data),retained=current.data.tracks.find(track=>track.id==='fujiwarahaji:music:194');
  if(!retained||retained.title!=='メッセージ')throw Error('Retained Message identity changed');
  const versionIds=new Set(current.data.versions.filter(version=>version.trackId===retained.id).map(version=>version.id));
  const retainedVideos=current.data.videos.filter(video=>versionIds.has(video.songVersionId));
  const report=applyFujiLibraryPolicy(data);validateLibrary(data);
  if(JSON.stringify(data.videos)!==JSON.stringify(current.data.videos))throw Error('Policy changed resources');
  if(!apply||!report.removedTracks.length)return {...report,retainedResources:retainedVideos.length,applied:false};
  await mkdir(out,{recursive:true});const backup=join(out,`before-${randomUUID()}.json`);await writeFile(backup,JSON.stringify(current),{flag:'wx',mode:0o600});
  await saveHistorySnapshot(client,current.version,current.data,{background:true});
  await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,randomUUID()]);
  return {...report,retainedResources:retainedVideos.length,applied:true,backup};
 });
 console.log(JSON.stringify(result));
}finally{await pool.end();}
