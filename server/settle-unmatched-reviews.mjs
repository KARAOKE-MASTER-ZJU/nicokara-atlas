import {pathToFileURL} from 'node:url';import {writeFile,mkdir} from 'node:fs/promises';
import {createPool, transaction} from './dist/db/database.js';
import {sourceImportCandidates,sourceCandidateAllowed,sourceCandidateQuery} from '@atlas/shared/rules/new-resource-rules.mjs';
import {unclassifiedTrack, appendImportPart, saveImportedLibrary} from './dist/domains/resources/import-service.js';
import {recordActivity} from './dist/domains/accounts/repository.js';
export async function settleUnmatchedReviews(pool,{apply=false}={}){
 return transaction(pool,async client=>{
  const reviews=(await client.query("SELECT r.* FROM resource_import_reviews r JOIN resource_search_jobs j ON j.id=r.job_id WHERE r.status='pending' AND j.job_type='import' ORDER BY r.id FOR UPDATE OF r")).rows;
  const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0],data=structuredClone(row.data),settled=[];let added=0;
  for(const review of reviews){const {item,part,candidateIds=[]}=review.payload,query=sourceCandidateQuery(item,part);
   const suggested=candidateIds.filter(id=>data.tracks.some(t=>t.id===id&&t.title!=='未归类'&&sourceCandidateAllowed(query,t)));
   if(suggested.length||sourceImportCandidates(data.tracks,query).length)continue;
   const trackId=unclassifiedTrack(data).id;added+=appendImportPart(data,item,part,trackId);settled.push({id:review.id,trackId});
  }
  const summary={apply,pending:reviews.length,unclassified:settled.length,added,remaining:reviews.length-settled.length};
  if(!apply||!settled.length)return summary;
  const directory='/var/lib/nicokara-atlas/backups';await mkdir(directory,{recursive:true});const backup=directory+'/unmatched-reviews-'+Date.now()+'.json';await writeFile(backup,JSON.stringify({version:row.version,reviews:reviews.filter(r=>settled.some(s=>s.id===r.id))}),{mode:0o600,flag:'wx'});
  const actor={id:'system:unmatched-review-settlement',username:'无模糊候选资源自动未归类',kind:'system'};
  if(added)await saveImportedLibrary(client,row,data,actor,'existing-review-settlement');
  for(const entry of settled)await client.query("UPDATE resource_import_reviews SET status='resolved',track_id=$2,updated_at=now() WHERE id=$1 AND status='pending'",[entry.id,entry.trackId]);
  await recordActivity(client,actor,'import.review-auto',summary);return {...summary,backup};
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const pool=createPool();try{console.log(JSON.stringify(await settleUnmatchedReviews(pool,{apply:process.argv.includes('--apply')})));}finally{await pool.end();}}
