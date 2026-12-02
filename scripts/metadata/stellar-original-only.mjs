import {randomUUID} from 'node:crypto';
import {createPool, transaction} from '#atlas-server/dist/db/database.js';
import {validateLibrary} from '#atlas-server/dist/domains/library/model.js';
import {saveHistorySnapshot} from '#atlas-server/dist/domains/library/history.js';

const pool=createPool();
try {
  console.log(JSON.stringify(await transaction(pool,async client=>{
    const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
    const data=structuredClone(current.data);
    const track=data.tracks.find(t=>t.id==='bandori:music:8fa7d0250f230c8a2a26bba3cfdda29c'&&t.title==='Stellar Stellar');
    if(!track)throw Error('Stellar Stellar identity changed');
    const versions=data.versions.filter(v=>v.trackId===track.id);
    const original=versions.find(v=>v.id==='metadata:edaeed1735f144e4e15e456db92b90d6'&&v.displayName==='星街すいせい'&&v.originalArtistSource);
    if(!original)throw Error('Original version evidence changed');
    const removed=versions.filter(v=>v.displayName==='RAISE A SUILEN×星街すいせい');
    if(versions.length!==1+removed.length)throw Error('Unexpected Stellar Stellar versions');
    const ids=new Set(removed.map(v=>v.id));
    if(data.videos.some(v=>ids.has(v.songVersionId)))throw Error('Collaboration resources need review before removal');
    data.versions=data.versions.filter(v=>!ids.has(v.id));
    validateLibrary(data);
    const changed=JSON.stringify(data)!==JSON.stringify(current.data);
    if(changed&&process.argv.includes('--apply')){
      await saveHistorySnapshot(client,current.version,current.data,{background:true});
      await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,randomUUID()]);
    }
    return {changed,applied:changed&&process.argv.includes('--apply'),removedVersions:removed.map(v=>v.displayName),retainedVersion:original.displayName,retainedResources:data.videos.filter(v=>v.songVersionId===original.id).length};
  })));
}finally{await pool.end();}
