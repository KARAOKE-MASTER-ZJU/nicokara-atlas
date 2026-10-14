import {randomUUID} from 'node:crypto';
import {transaction} from './database.mjs';
import {saveHistorySnapshot} from './history.mjs';
import {validateLibrary} from './library.mjs';
import {assignSongRelease,llSongRelease} from './song-release.mjs';

export function planSongReleaseBackfill(current,rows) {
 const library=structuredClone(current),changes=[];
 for(const row of rows) {
  if(row.kind!=='track')continue;
  const source=row.source_data;
  const target=library.tracks.find(t=>t.id===row.library_entity_id||t.id===row.id||(t.additionalIds||[]).includes(row.id));
  const release=source.releaseDate||(source.llfans?llSongRelease(source.llfans):null);
  if(target&&assignSongRelease(target,release))changes.push({id:target.id,title:target.title,releaseDate:target.releaseDate});
 }
 const known=library.tracks.filter(t=>t.releaseDate?.date).length;
 return {library:validateLibrary(library),report:{total:library.tracks.length,known,unknown:library.tracks.length-known,updated:changes.length,changes}};
}

export async function backfillSongReleases(pool,{apply=false}={}) {
 return transaction(pool,async client=>{
  const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
  if(!current)throw Error('Missing main library');
  const rows=(await client.query("SELECT id,kind,library_entity_id,source_data FROM metadata_entities WHERE kind='track' ORDER BY id")).rows;
  const {library,report}=planSongReleaseBackfill(current.data,rows);
  if(apply&&report.updated){
   await saveHistorySnapshot(client,current.version,current.data);
   await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[library,randomUUID()]);
  }
  return {...report,applied:apply&&report.updated>0};
 });
}
