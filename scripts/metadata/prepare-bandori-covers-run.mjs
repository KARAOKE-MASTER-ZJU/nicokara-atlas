import {writeFileSync} from 'node:fs';
const program=`
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPool,transaction} from '/opt/nicokara-atlas/current/server/db/database.mjs';
import {validateLibrary,enforceRecordingStatus} from '/opt/nicokara-atlas/current/server/library/library.mjs';
import {appendBandoriCovers} from '/opt/nicokara-atlas/metadata/current/server/metadata/bandori-covers.mjs';
const full=JSON.parse(await readFile('/opt/nicokara-atlas/metadata/current/outputs/bang-dream-jp/catalog.json','utf8'));
const collection=JSON.parse(await readFile('/opt/nicokara-atlas/metadata/current/outputs/bang-dream-jp/report.json','utf8'));
if(collection.region!=='jp'||collection.failures.length)throw Error('Incomplete JP source collection');
const pool=createPool();
try {await transaction(pool,async client=>{
 const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
 if(!current)throw Error('Missing current library');
 const result=appendBandoriCovers(current.data,full);
 enforceRecordingStatus(result.library);
 const data=validateLibrary(result.library);
 const oldVersions=new Set(current.data.versions.map(v=>v.id));
 const newVersions=data.versions.filter(v=>!oldVersions.has(v.id));
 if(newVersions.some(v=>v.displayName||v.tagIds.some(id=>id.startsWith('performer-')&&id!=='performer-unadded')))throw Error('Singer unexpectedly imported');
 for(const kind of ['tracks','versions','videos'])for(const old of current.data[kind]){
  const updated=data[kind].find(v=>v.id===old.id);
  if(kind==='tracks'){const {tagIds:before,...a}=old,{tagIds:after,...b}=updated;if(JSON.stringify(a)!==JSON.stringify(b)||before.some(id=>!after.includes(id)))throw Error('Existing track changed');}
  else if(JSON.stringify({...old,tagIds:old.tagIds.map(id=>id==='bandori-cover-singer-pending'?'performer-unadded':id)})!==JSON.stringify(updated))throw Error('Existing item changed');
 }
 const repeat=appendBandoriCovers(data,full);
 if(repeat.report.addedTracks||repeat.report.addedVersions)throw Error('Repeat import adds duplicates');
 const report={...result.report,reviews:result.reviews,sourceCollectedAt:collection.collectedAt,newVersionsWithoutSingers:newVersions.length,apply:process.env.APPLY_COVERS==='1'};
 console.log(JSON.stringify(report));
 if(result.reviews.length)throw Error('Ambiguous song matches require resolution');
 if(process.env.APPLY_COVERS!=='1'||JSON.stringify(data)===JSON.stringify(current.data))return;
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');
 const backup='/var/lib/nicokara-atlas/backups/bandori-covers-before-'+stamp+'.json';
 await writeFile(backup,JSON.stringify(current),{mode:0o600,flag:'wx'});
 await client.query('INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[current.version,current.data]);
 const version=randomUUID();
 await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
 await writeFile('/var/lib/nicokara-atlas/metadata/bandori-covers-import-report.json',JSON.stringify({...report,backup,version},null,2));
 console.log(JSON.stringify({committed:true,backup,version,tracks:data.tracks.length,versions:data.versions.length,videos:data.videos.length}));
 });}finally{await pool.end();}
`;
const header="set -euo pipefail\nset -a\n. /etc/nicokara-atlas/app.env\nset +a\n";
writeFileSync('outputs/bandori-covers-preview.sh',header+"/opt/node-v24.19.0-linux-x64/bin/node --input-type=module <<'JS'\n"+program+'\nJS\n');
writeFileSync('outputs/bandori-covers-apply.sh',header+"export APPLY_COVERS=1\n/opt/node-v24.19.0-linux-x64/bin/node --input-type=module <<'JS'\n"+program+'\nJS\n');
