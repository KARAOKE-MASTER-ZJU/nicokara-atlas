import {pathToFileURL} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPool,transaction} from './db/database.mjs';
import {saveHistorySnapshot} from './library/history.mjs';
import {recordActivity} from './accounts/audit.mjs';
import {bilibili} from './resources/search-runtime.mjs';

// Only repair the exact generated duplicate; never overwrite an edited title.
export function duplicateTitleCandidates(data){
 return data.videos.filter(v=>v.sourceTitle&&v.sourceTitle===v.sourcePartTitle&&v.title===`${v.sourceTitle} / ${v.sourcePartTitle}`);
}
export function singlePartTitleChanges(videos,directories){
 return videos.filter(v=>{
  const parts=directories.get(v.url)?.parts;
  return parts?.length===1&&Number(parts[0].page)===1&&Number(new URL(v.url).searchParams.get('p')||1)===1;
 }).map(v=>({id:v.id,before:v.title,after:v.sourceTitle}));
}
export async function repairSinglePartTitles(pool,apply=false){
 const row=(await pool.query("SELECT data,version FROM library_state WHERE id='main'")).rows[0];
 const candidates=duplicateTitleCandidates(row.data),directories=new Map(),byVideo=new Map();let failed=0;
 for(const video of candidates){
  const url=new URL(video.url);url.search='';const key=url.href;
  if(!byVideo.has(key)){
   const response=await bilibili.readCollection(new Request('http://localhost/api/bilibili-collection?'+new URLSearchParams({url:key})));
   const body=await response.json();byVideo.set(key,response.ok?body.item:null);
   if(!response.ok)failed++;
   await new Promise(resolve=>setTimeout(resolve,400));
  }
  directories.set(video.url,byVideo.get(key));
  if(directories.size%25===0)console.log(JSON.stringify({checked:directories.size,total:candidates.length,failed}));
 }
 const changes=singlePartTitleChanges(candidates,directories);
 const summary={apply,candidates:candidates.length,changed:changes.length,failed,retained:candidates.length-changes.length};
 if(!apply||!changes.length)return summary;
 return transaction(pool,async client=>{
  const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
  const data=structuredClone(current.data),byId=new Map(data.videos.map(v=>[v.id,v]));
  const safe=changes.filter(c=>{const v=byId.get(c.id),original=candidates.find(v=>v.id===c.id);return v?.title===c.before&&v.url===original.url&&v.sourceTitle===c.after&&v.sourcePartTitle===original.sourcePartTitle;});
  if(!safe.length)return {...summary,changed:0};
  await mkdir('/var/lib/nicokara-atlas/backups',{recursive:true});
  const backup='/var/lib/nicokara-atlas/backups/single-part-titles-'+Date.now()+'.json';
  await writeFile(backup,JSON.stringify(current),{mode:0o600,flag:'wx'});
  await saveHistorySnapshot(client,current.version,current.data);
  for(const change of safe)byId.get(change.id).title=change.after;
  const version=randomUUID();await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
  await recordActivity(client,{id:'system:single-part-titles',username:'修复单分P资源标题',kind:'system'},'import.write',{version,previousVersion:current.version,resourceIds:safe.map(c=>c.id)});
  return {...summary,changed:safe.length,backup};
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const pool=createPool();try{console.log(JSON.stringify(await repairSinglePartTitles(pool,process.argv.includes('--apply'))));}finally{await pool.end();}
}
