import {acceptTaskSubmission} from '../tasks/task-submission.mjs';
import {saveHistorySnapshot} from '../library/history.mjs';
import {resourceUnavailable} from '../resources/resource-status.mjs';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {transaction} from '../db/database.mjs';
import {validateLibrary} from '../library/library.mjs';
import {recordActivity} from '../accounts/audit.mjs';

export const vocalPolicy=JSON.parse(readFileSync(new URL('../../scripts/vocal-detect/panns-policy.json',import.meta.url),'utf8'));
export const vocalJobSchema=`CREATE TABLE IF NOT EXISTS vocal_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,labeled integer NOT NULL DEFAULT 0,review_count integer NOT NULL DEFAULT 0,
 failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,elapsed_seconds double precision NOT NULL DEFAULT 0,
 current_title text,current_phase text,current_seconds double precision NOT NULL DEFAULT 0,current_duration double precision,
 results jsonb NOT NULL DEFAULT '[]',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE vocal_jobs ADD COLUMN IF NOT EXISTS current_attempts integer NOT NULL DEFAULT 0;
 CREATE INDEX IF NOT EXISTS vocal_job_queue ON vocal_jobs(created_at) WHERE status IN ('queued','running','paused');`;

export function classifyVocal(mean,coverage){
 if(typeof mean!=='number'||!Number.isFinite(mean))return 'review';
 if(mean<=vocalPolicy.offThreshold)return 'off';
 if(mean>=vocalPolicy.onThreshold)return 'on';
 if(mean>=vocalPolicy.reviewOnMeanThreshold&&typeof coverage==='number'&&Number.isFinite(coverage)&&coverage>vocalPolicy.reviewOnCoverageThreshold)return 'on';
 return 'review';
}
export function vocalEligible(video,item){if(item?.relabel)return !!video&&!resourceUnavailable(video)&&JSON.stringify([...(video.tagIds||[])].sort())===JSON.stringify(item.expectedTags);return !!video&&!resourceUnavailable(video)&&(video.tagIds||[]).includes('vocal-unmarked')&&!(video.tagIds||[]).some(id=>['on','off'].includes(id));}
export function canonicalVocalUrl(value){
 try{const url=new URL(value);if(!['www.bilibili.com','bilibili.com'].includes(url.hostname)||!/^\/video\/BV[0-9a-zA-Z]+\/?$/.test(url.pathname))return null;
 const part=url.searchParams.get('p');if(part!==null&&!/^[1-9][0-9]{0,4}$/.test(part))return null;
 return 'https://www.bilibili.com'+url.pathname.replace(/\/?$/,'/')+(part?'?p='+part:'');}catch{return null;}
}
export function applyVocalResult(data,item,result){
 const video=data.videos.find(v=>v.id===item.videoId);
 if(!vocalEligible(video,item)||video.url!==item.url)return {outcome:'skipped'};
 const label=classifyVocal(result.mean,result.coverage);
 const marker='vocal-pending-confirmation';
 video.tagIds=video.tagIds.filter(id=>!['on','off','vocal-unmarked',marker].includes(id));
 video.tagIds.push(...(label==='review'?[marker]:[label]));
 for(const id of video.tagIds.filter(id=>[marker,'on','off','vocal-unmarked'].includes(id)))if(!data.tags.some(t=>t.id===id))data.tags.push({id,name:({[marker]:'Vocal待确认',on:'On Vocal',off:'Off Vocal','vocal-unmarked':'未标注Vocal'})[id],scope:'video',category:'人声'});
 return {outcome:label==='review'?'review':'labeled',label};
}
export async function createVocalJob(pool,videoIds,actor,{relabel=false,requestId}={}){
 if(!Array.isArray(videoIds)||!videoIds.length||videoIds.some(id=>typeof id!=='string'||id.length>200))throw Object.assign(new Error('请选择已保存的视频资源'),{status:400});
 return acceptTaskSubmission(pool,{requestId,actor,kind:'vocal',intent:{videoIds:[...new Set(videoIds)],relabel}},async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742911)');
  const data=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
  const selected=new Set(videoIds);
  const savedIds=new Set(data?.videos.map(v=>v.id));
  if([...selected].some(id=>!savedIds.has(id)))throw Object.assign(new Error('选中资源尚未保存，请先保存编辑内容'),{status:400});
  const active=(await client.query("SELECT * FROM vocal_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE")).rows;
  const occupied=new Set(active.flatMap(j=>j.items.slice(j.completed||0).map(i=>i.videoId)));
  const items=data.videos.filter(v=>selected.has(v.id)&&!occupied.has(v.id)&&(relabel?!resourceUnavailable(v):vocalEligible(v))&&canonicalVocalUrl(v.url)).map(v=>({videoId:v.id,title:v.title,url:v.url,...(relabel?{relabel:true,expectedTags:[...(v.tagIds||[])].sort()}:{})}));
  if(!items.length){const existing=active.find(j=>j.items.some(i=>selected.has(i.videoId)));if(existing)return publicVocalJob(existing);throw Object.assign(new Error('没有符合条件的 Bilibili 资源：已跳过不可用、已在队列中或不符合标注范围的资源'),{status:400});}
  if(active.length){const target=active[0],merged=[...target.items,...items];await client.query('UPDATE vocal_jobs SET items=$2,updated_at=now() WHERE id=$1',[target.id,JSON.stringify(merged)]);await recordActivity(client,actor,'vocal.merge',{jobId:target.id,count:items.length});return publicVocalJob({...target,items:merged});}
  const row=(await client.query("INSERT INTO vocal_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *",[randomUUID(),JSON.stringify(items),JSON.stringify(actor)])).rows[0];
  await recordActivity(client,actor,'vocal.submit',{jobId:row.id,count:items.length});
  return publicVocalJob(row);
 },async(client,id)=>{const row=(await client.query('SELECT * FROM vocal_jobs WHERE id=$1',[id])).rows[0];return row&&publicVocalJob(row);});
}
export function publicVocalJob(row){
 const remaining=Math.max(0,row.items.length-row.completed);
 const average=row.completed?row.elapsed_seconds/row.completed:90;
 return {id:row.id,status:row.status,total:row.items.length,completed:row.completed,labeled:row.labeled,review_count:row.review_count,failed:row.failed,skipped:row.skipped,
  current_title:row.current_title,current_phase:row.current_phase,current_seconds:row.current_seconds,current_duration:row.current_duration,
  estimated_seconds:remaining?Math.ceil(average*remaining):0,estimate_provisional:row.completed<3,updated_at:row.updated_at};
}
export async function listVocalJobs(pool){return {jobs:(await pool.query("SELECT * FROM vocal_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12")).rows.map(publicVocalJob)};}
export async function cancelVocalJob(pool,id){
 if(typeof id!=='string'||!id)throw Object.assign(new Error('任务 ID 无效'),{status:400});
 const row=(await pool.query("UPDATE vocal_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(new Error('任务已结束或不存在'),{status:404});
 return publicVocalJob(row);
}
export async function finishVocalItem(pool,job,item,result,elapsedSeconds){
 return transaction(pool,async client=>{
  const current=(await client.query('SELECT * FROM vocal_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
  if(current?.status!=='running'||current.items[current.completed]?.videoId!==item.videoId)return;
  const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
  const data=structuredClone(row.data);
  const outcome=result.error?'failed':applyVocalResult(data,item,result).outcome;
  if(['labeled','review'].includes(outcome)){
   validateLibrary(data);
   const version=randomUUID();
   await saveHistorySnapshot(client,row.version,row.data,{background:true});
   await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
   await recordActivity(client,current.actor,'vocal.label',{jobId:job.id,videoId:item.videoId,label:classifyVocal(result.mean,result.coverage),mean:result.mean,coverage:result.coverage,version});
  }
  await client.query("UPDATE vocal_jobs SET completed=completed+1,labeled=labeled+$2,review_count=review_count+$3,failed=failed+$4,skipped=skipped+$5,elapsed_seconds=elapsed_seconds+$6,results=results||$7::jsonb,current_attempts=0,current_title=NULL,current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1",[job.id,Number(outcome==='labeled'),Number(outcome==='review'),Number(outcome==='failed'),Number(outcome==='skipped'),elapsedSeconds,JSON.stringify([{videoId:item.videoId,outcome,mean:result.mean,coverage:result.coverage,error:result.error||null}])]);
 });
}

export async function setVocalJobPaused(pool,id,paused){
 if(typeof id!=='string'||!id)throw Object.assign(Error('任务 ID 无效'),{status:400});
 const row=(await pool.query(paused
  ? "UPDATE vocal_jobs SET status='paused',current_attempts=0,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
  : "UPDATE vocal_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(Error('任务状态已改变，请刷新后重试'),{status:409});
 return publicVocalJob(row);
}
