import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve,join} from 'node:path';
import {createPool, transaction} from '#atlas-server/dist/db/database.js';
import {validateLibrary} from '#atlas-server/dist/domains/library/model.js';
import {saveHistorySnapshot} from '#atlas-server/dist/domains/library/history.js';
import {applyBandoriOriginalCredits} from '#atlas-server/dist/domains/metadata/bandori-original-credits.js';

const manifest=JSON.parse(await readFile(new URL('./bandori-moegirl-original-credits.json',import.meta.url),'utf8'));
const pool=createPool(),apply=process.argv.includes('--apply');
try{
 console.log(JSON.stringify(await transaction(pool,async client=>{
  const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
  if(!current)throw Error('Missing main library');
  const data=structuredClone(current.data),report=applyBandoriOriginalCredits(data,manifest);
  validateLibrary(data);
  if(JSON.stringify(data.tracks)!==JSON.stringify(current.data.tracks)||JSON.stringify(data.videos)!==JSON.stringify(current.data.videos))throw Error('Original credits changed songs or resources');
  const changed=JSON.stringify(data)!==JSON.stringify(current.data);
  if(changed&&apply){
   const out=resolve(process.env.BANDORI_CREDIT_BACKUP_OUT||'outputs/bandori-original-credit-backups');
   await mkdir(out,{recursive:true});
   await writeFile(join(out,`before-${randomUUID()}.json`),JSON.stringify(current),{flag:'wx',mode:0o600});
   await saveHistorySnapshot(client,current.version,current.data,{background:true});
   await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,randomUUID()]);
  }
  return {...report,changed,applied:changed&&apply};
 })));
}finally{await pool.end();}
