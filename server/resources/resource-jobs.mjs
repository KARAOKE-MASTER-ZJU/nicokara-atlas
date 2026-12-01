import {acceptTaskSubmission} from '../tasks/task-submission.mjs';
import {saveHistorySnapshot} from '../library/history.mjs';
import {randomUUID} from 'node:crypto';
import worker from '../../worker/index.js';
import {searchPolicyStatus} from '../../worker/index.js';
import {transaction} from '../db/database.mjs';
import {validateLibrary,enforceRecordingStatus} from '../library/library.mjs';
import {prepareAssignedResourceParts,planSourceImport,tagNewResources} from '../../shared/rules/new-resource-rules.mjs';
import {enforceUploaderTags} from '../library/uploader-tags.mjs';
import {resourceIdentity} from '../../shared/rules/search-rules.mjs';
import {recordActivity} from '../accounts/audit.mjs';
import {abortableSleep} from '../../worker/search-policy.mjs';
import {runImportJob,saveResourceReview} from './import-jobs.mjs';
import {searchPolicy} from '../../worker/search-policy.mjs';

export const resourceJobSchema=`CREATE TABLE IF NOT EXISTS resource_search_jobs (
 id text PRIMARY KEY, status text NOT NULL, track_ids jsonb NOT NULL,
 completed integer NOT NULL DEFAULT 0, added integer NOT NULL DEFAULT 0,
 current_title text, failures jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_not_before timestamptz;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_completed integer NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS resource_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS attribution_counts jsonb NOT NULL DEFAULT '{}';
 DROP INDEX IF EXISTS one_active_resource_job;
 CREATE UNIQUE INDEX IF NOT EXISTS one_running_resource_job ON resource_search_jobs ((true)) WHERE status='running';`;

export function appendSearchResources(library,trackId,items,{reviewedIds=new Set()}={}) {
 const data=structuredClone(library),track=data.tracks.find(t=>t.id===trackId);
 if(!track)throw new Error('歌曲已删除，跳过');
 if(!data.versions.some(v=>v.trackId===trackId))throw new Error('没有明确原唱，跳过');
 let count=0;
 const reviews=[],counts={added:0,duplicate:0,noName:0,ambiguous:0,metadataFailure:0,unrelated:0};
 const trackVersionIds=new Set(data.versions.filter(v=>v.trackId===trackId).map(v=>v.id));
 const existingUrls=new Set(data.videos.filter(v=>trackVersionIds.has(v.songVersionId)).map(v=>resourceIdentity(v.url)));
 for(const item of items){
  if(item.metadataComplete===false||!item.parts?.length){counts.metadataFailure++;continue;}
  const sourcePlan=planSourceImport(data.tracks,item,data.versions).filter(entry=>!reviewedIds.has(`${item.bvid}#${Number(entry.part.page)||1}`));
  for(const entry of sourcePlan){
   if(entry.status==='review'&&entry.candidateIds.includes(trackId)){
    const identity=`${item.bvid}#${Number(entry.part.page)||1}`;
    if(!data.videos.some(v=>resourceIdentity(v.url)===identity)){reviews.push({item,entry});counts.ambiguous++;}
   }else if(entry.status==='unmatched')counts.noName++;
   else if(entry.trackId&&entry.trackId!==trackId)counts.unrelated++;
  }
  const parts=prepareAssignedResourceParts(trackId,item,sourcePlan).filter(p=>{
   if(existingUrls.has(resourceIdentity(p.url))){counts.duplicate++;return false;}return true;
  });
  const multi=item.parts?.length>1;
  const added=parts.map(p=>({id:`video-background-${randomUUID()}`,songVersionId:p.versionId,title:item.title+(multi?` / ${p.part||'P'+p.page}`:''),sourceTitle:item.title,sourcePartTitle:p.part||'',sourceTags:p.sourceTags,url:p.url,platform:'Bilibili',duration:p.duration||(multi?'':item.duration)||'',tagIds:[],note:'',uploader:item.author||'',uploaderId:/^[1-9][0-9]*$/.test(String(item.uploaderId??''))?String(item.uploaderId):null,priority:Number(item.videoWeight)||0,weightMetadata:item.weightMetadata,available:true,reviewEligible:true}));
  tagNewResources(added,data.videos,[track.title,...track.aliases||[]]);
  for(const video of added){video.tagIds.push('pending-review');for(const id of video.tagIds)if(!data.tags.some(t=>t.id===id))data.tags.push({id,name:({on:'On Vocal',off:'Off Vocal','vocal-unmarked':'未标注Vocal','pending-review':'待审核','custom-time-anomaly':'时间异常'})[id]||id,scope:'video'});}
  data.videos.push(...added);added.forEach(video=>existingUrls.add(resourceIdentity(video.url)));count+=added.length;
 }
 if(count){enforceUploaderTags(data);enforceRecordingStatus(data);validateLibrary(data);}
 counts.added=count;
 return {data,added:count,reviews,counts,hasResources:existingUrls.size>0};
}

async function persistSearchAttribution(client,job,merged){
 if(!Object.values(merged.counts).some(Boolean))return;
 let pending=0;
 for(const {item,entry} of merged.reviews)pending+=await saveResourceReview(client,job.id,item,entry);
 await client.query('UPDATE resource_search_jobs SET pending=pending+$2,attribution_counts=$3 WHERE id=$1',[job.id,pending,JSON.stringify(Object.fromEntries(Object.entries(merged.counts).map(([key,value])=>[key,(Number(job.attribution_counts?.[key])||0)+value])))]);
}

async function prepareSearchAttribution(client,library,trackId,items){
 const identities=[...new Set(items.flatMap(item=>(item.parts||[]).map(part=>`${item.bvid}#${Number(part.page)||1}`)))];
 const reviews=identities.length?(await client.query('SELECT id FROM resource_import_reviews WHERE id=ANY($1::text[])',[identities])).rows:[];
 return appendSearchResources(library,trackId,items,{reviewedIds:new Set(reviews.map(r=>r.id))});
}

export async function createResourceJob(pool,trackIds,actor,requestId){
 if(!Array.isArray(trackIds)||!trackIds.length||trackIds.length>10000||trackIds.some(id=>typeof id!=='string'))throw Object.assign(new Error('请选择已保存的歌曲'),{status:400});
 return acceptTaskSubmission(pool,{requestId,actor,kind:'search',intent:[...new Set(trackIds)]},async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742901)');
  const data=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
  const ids=[...new Set(trackIds)];
  if(ids.some(id=>!data?.tracks.some(t=>t.id===id)))throw Object.assign(new Error('选中歌曲尚未保存到服务器'),{status:400});
  const active=(await client.query("SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE WHEN status IN ('running','paused') THEN 0 ELSE 1 END,created_at,id FOR UPDATE")).rows;
  const barrier=active.findLastIndex(job=>job.job_type&&job.job_type!=='search');
  const waiting=active.filter((job,index)=>index>barrier&&['queued','running','paused'].includes(job.status)&&!job.retry_completed&&!job.retry_track_ids?.length&&(!job.job_type||job.job_type==='search'));
  const occupied=new Set(active.filter(job=>!waiting.includes(job)).flatMap(job=>job.track_ids));
  const merged=[...new Set([...waiting.flatMap(job=>job.track_ids),...ids])].filter(id=>!occupied.has(id));
  const trackActors=Object.assign(Object.create(null),...waiting.map(job=>job.track_actors||{}));
  for(const job of waiting)for(const id of job.track_ids)if(!Object.hasOwn(trackActors,id))trackActors[id]=job.actor||null;
  if(actor)for(const id of ids)if(!Object.hasOwn(trackActors,id))trackActors[id]=actor;
  if(waiting.length){
   const target=waiting[0];
   const row=(await client.query('UPDATE resource_search_jobs SET track_ids=$2,updated_at=now() WHERE id=$1 RETURNING *',[target.id,JSON.stringify(merged)])).rows[0];
   for(const extra of waiting.slice(1))await client.query("UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status='queued' RETURNING *",[extra.id]);
   if(actor){await client.query('UPDATE resource_search_jobs SET track_actors=$2 WHERE id=$1',[row.id,JSON.stringify(trackActors)]);await recordActivity(client,actor,'search.submit',{jobId:row.id,trackIds:ids});}
   return row;
  }
  if(!merged.length)return active[0];
  const row=(await client.query("INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at) VALUES($1,'queued',$2,'[]',clock_timestamp()) RETURNING *",[randomUUID(),JSON.stringify(merged)])).rows[0];
  if(actor){await client.query('UPDATE resource_search_jobs SET actor=$2,track_actors=$3 WHERE id=$1',[row.id,JSON.stringify(actor),JSON.stringify(trackActors)]);await recordActivity(client,actor,'search.submit',{jobId:row.id,trackIds:ids});}
  return row;
 },async(client,id)=>{return (await client.query('SELECT * FROM resource_search_jobs WHERE id=$1',[id])).rows[0];});
}
export async function latestResourceJob(pool){
 const jobs=(await pool.query("SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created_at,id")).rows;
 const job=jobs[0]||(await pool.query('SELECT * FROM resource_search_jobs ORDER BY created_at DESC,id DESC LIMIT 1')).rows[0];
 if(!job)return null;
 const {actor,track_actors,...publicJob}=job;
 const completed=(job.completed||0)+(job.retry_completed||0),remaining=Math.max(0,job.track_ids.length-(job.completed||0))+Math.max(0,(job.retry_track_ids?.length||0)-(job.retry_completed||0));
 const average=completed&&job.elapsed_seconds>0?job.elapsed_seconds/completed:30;
 return {...publicJob,estimated_seconds:Math.ceil(remaining*Math.max(2,average)),estimate_provisional:!(completed&&job.elapsed_seconds>0),queued_jobs:jobs.slice(1).map(({id,status,track_ids,created_at,job_type,source,total})=>({id,status,track_ids,created_at,job_type,source,total})),search_strategy:searchPolicyStatus()};
}

export async function cancelResourceJob(pool,id){
 if(typeof id!=='string'||!id)throw Object.assign(new Error('任务 ID 无效'),{status:400});
 const row=(await pool.query("UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",[id])).rows[0];
 if(row)return row;
 const existing=(await pool.query('SELECT * FROM resource_search_jobs WHERE id=$1',[id])).rows[0];
 if(!existing)throw Object.assign(new Error('任务不存在'),{status:404});
 return existing;
}

export async function setResourceJobPaused(pool,id,paused){
 if(typeof id!=='string'||!id)throw Object.assign(new Error('任务 ID 无效'),{status:400});
 const sql=paused
  ? "UPDATE resource_search_jobs SET status='paused',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
  : "UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' RETURNING *";
 const row=(await pool.query(sql,[id])).rows[0];
 if(row)return row;
 const existing=(await pool.query('SELECT * FROM resource_search_jobs WHERE id=$1',[id])).rows[0];
 if(!existing)throw Object.assign(new Error('任务不存在'),{status:404});
 return existing;
}
export const SKIPPED_SONG_PAUSE_MS=10*60*1000;
export function skippedSongPauseUntil(job,index,now=Date.now()){
 const failed=new Set((job.failures||[]).map(f=>f.trackId));
 failed.add(job.track_ids[index]);
 let consecutive=0;
 for(let i=index;i>=0&&failed.has(job.track_ids[i]);i--)consecutive++;
 return consecutive>0&&consecutive%5===0?new Date(now+SKIPPED_SONG_PAUSE_MS).toISOString():null;
}
export function automaticPauseExpired(job,now=Date.now()){
 return job.status==='paused'&&job.retry_not_before!=null&&new Date(job.retry_not_before).getTime()<=now;
}
export function nextResourceStep(job){
 if(job.completed<job.track_ids.length)return {trackId:job.track_ids[job.completed],index:job.completed,retry:false};
 return null;
}
export function setSearchRetryTag(data,trackId,pending){
 const track=data.tracks.find(t=>t.id===trackId);
 if(!track)return false;
 const id='pending-resource-search';
 if(pending){
  if(!data.tags.some(t=>t.id===id))data.tags.push({id,name:'待重新搜索',scope:'track',category:'收录状态'});
  if((track.tagIds||[]).includes(id))return false;
  track.tagIds=[...(track.tagIds||[]),id];
 }else{
  if(!(track.tagIds||[]).includes(id))return false;
  track.tagIds=track.tagIds.filter(t=>t!==id);
 }
 return true;
}
export const RESOURCE_SEARCH_MAX_ATTEMPTS=3;
export async function searchResources(request,context,{wait=abortableSleep}={}){
 let partialResult;
 for(let attempt=1;attempt<=RESOURCE_SEARCH_MAX_ATTEMPTS;attempt++){
  request.signal.throwIfAborted();
  try{
   const response=await worker.fetch(request.clone(),{},context);
   request.signal.throwIfAborted();
   const result=await response.json();
   if(!response.ok||!result.success)throw Object.assign(new Error(result.message||'搜索失败'),{retryable:response.status>=500||response.status===429||!!result.searchRejected});
   if(result.incomplete){partialResult=result;throw Object.assign(new Error('部分视频目录获取失败，将重试当前歌曲'),{retryable:true});}
   return result;
  }catch(error){
   request.signal.throwIfAborted();
   error.attempts=attempt;
   if(partialResult)error.partialResult=partialResult;
   if(error.retryable===false||attempt===RESOURCE_SEARCH_MAX_ATTEMPTS)throw error;
   await wait(attempt*5000,request.signal);
  }
 }
}

export function startResourceJobRunner(pool,{now=Date.now,tickIntervalMs=3000,wait=abortableSleep}={}){
 let busy=false;
 const tick=async()=>{
  if(busy)return;busy=true;let lease;
  try{
   lease=await pool.connect();
   if(!(await lease.query('SELECT pg_try_advisory_lock(742902) AS locked')).rows[0].locked)return;
   let job=(await lease.query("SELECT * FROM resource_search_jobs WHERE status IN ('queued','running') OR (status='paused' AND retry_not_before<=$1) ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END,created_at,id LIMIT 1",[new Date(now()).toISOString()])).rows[0];
   if(!job)return;
   if(job.status==='paused'){
    if(!automaticPauseExpired(job,now()))return;
    const resumed=await lease.query("UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' AND retry_not_before<=$2 RETURNING id",[job.id,new Date(now()).toISOString()]);
    if(!resumed.rows.length)return;
   }
   const claimed=await lease.query("UPDATE resource_search_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",[job.id]);
   if(!claimed.rows.length)return;
   if(job.job_type!=='import')await searchPolicy.resetFailures();
   while(true){
    job=(await pool.query('SELECT * FROM resource_search_jobs WHERE id=$1',[job.id])).rows[0];
    if(job.status!=='running')return;
    if(job.job_type==='import'){await runImportJob(pool,job,{now,wait});return;}
    const step=nextResourceStep(job);if(!step)break;
    const {trackId,index:i,retry}=step;const stepStarted=now();
    const controller=new AbortController();
    const songStarted=Date.now();
    let checking=false;
    const checkCancellation=async()=>{
     if(checking)return;checking=true;
     try{const state=(await pool.query('SELECT status FROM resource_search_jobs WHERE id=$1',[job.id])).rows[0];if(state?.status!=='running')controller.abort();}
     catch(error){controller.abort(error);}finally{checking=false;}
    };
    await checkCancellation();if(controller.signal.aborted)return;
    const monitor=setInterval(()=>void checkCancellation(),1000);

    try{
     const current=(await pool.query("SELECT data FROM library_state WHERE id='main'")).rows[0].data;
     const track=current.tracks.find(t=>t.id===trackId);if(!track)throw new Error('歌曲已删除');

     const started=await pool.query("UPDATE resource_search_jobs SET current_title=$2,updated_at=now() WHERE id=$1 AND status='running' RETURNING id",[job.id,track.title]);
     if(!started.rows.length)return;
     const result=await searchResources(new Request(`http://127.0.0.1/api/bilibili-search?keyword=${encodeURIComponent(track.title)}`,{signal:controller.signal}),{waitUntil(p){p.catch(()=>{});}},{wait});
     await transaction(pool,async client=>{
      const state=(await client.query('SELECT status FROM resource_search_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
      if(state?.status!=='running')return;
      await client.query('UPDATE resource_search_jobs SET elapsed_seconds=elapsed_seconds+$2 WHERE id=$1',[job.id,Math.max(0,(now()-stepStarted)/1000)]);
      const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
      const merged=await prepareSearchAttribution(client,row.data,trackId,result.items||[]);
      await persistSearchAttribution(client,job,merged);
      const visited=new Set(job.track_ids.slice(0,retry?job.completed:i+1));
      const resourceVersionIds=new Set(merged.data.videos.map(v=>v.songVersionId));
      const resourceTrackIds=[...new Set(merged.data.versions.filter(v=>visited.has(v.trackId)&&resourceVersionIds.has(v.id)).map(v=>v.trackId))];
      await client.query('UPDATE resource_search_jobs SET resource_track_ids=$2 WHERE id=$1',[job.id,JSON.stringify(resourceTrackIds)]);
      const clearedRetryTag=setSearchRetryTag(merged.data,trackId,false);
      if(merged.added||clearedRetryTag){await saveHistorySnapshot(client,row.version,row.data,{background:true});const version=randomUUID();await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[merged.data,version]);await recordActivity(client,Object.hasOwn(job.track_actors||{},trackId)?job.track_actors[trackId]:job.actor,'search.import',{jobId:job.id,trackId,version,added:merged.added});}
      if(retry)await client.query("UPDATE resource_search_jobs SET retry_completed=$2,added=added+$3,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$4),'[]'::jsonb),updated_at=now() WHERE id=$1",[job.id,i+1,merged.added,trackId]);
      else await client.query("UPDATE resource_search_jobs SET completed=$2,added=added+$3,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$4),'[]'::jsonb),updated_at=now() WHERE id=$1",[job.id,i+1,merged.added,trackId]);
     });
    }catch(error){
     if(controller.signal.aborted)return;
     await transaction(pool,async client=>{
      const state=(await client.query('SELECT status FROM resource_search_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
      if(state?.status!=='running')return;
      const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
      const partial=error.partialResult?await prepareSearchAttribution(client,row.data,trackId,error.partialResult.items||[]):null;
      const data=partial?.data||structuredClone(row.data);
      if(partial){await persistSearchAttribution(client,job,partial);await client.query('UPDATE resource_search_jobs SET added=added+$2 WHERE id=$1',[job.id,partial.added]);}
      const retryTagChanged=setSearchRetryTag(data,trackId,true);
      if(partial?.added||retryTagChanged){
       validateLibrary(data);
       await saveHistorySnapshot(client,row.version,row.data,{background:true});
       const version=randomUUID();
       await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
       if(partial?.added)await recordActivity(client,Object.hasOwn(job.track_actors||{},trackId)?job.track_actors[trackId]:job.actor,'search.import',{jobId:job.id,trackId,version,added:partial.added,partial:true});
      }
      const retryCurrent=error.attempts>=RESOURCE_SEARCH_MAX_ATTEMPTS;
      const pauseUntil=retryCurrent?new Date(now()+SKIPPED_SONG_PAUSE_MS).toISOString():skippedSongPauseUntil(job,i,now());
      await client.query("UPDATE resource_search_jobs SET completed=$2,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$3),'[]'::jsonb) || $4::jsonb,current_title=NULL,retry_not_before=$5,status=CASE WHEN $5::timestamptz IS NOT NULL THEN 'paused' ELSE status END,updated_at=now() WHERE id=$1 AND status='running'",[job.id,retryCurrent?i:i+1,trackId,JSON.stringify([{trackId,message:error.message,attempts:error.attempts||1}]),pauseUntil]);
      if(pauseUntil)console.info('Resource search auto-pause:',JSON.stringify({jobId:job.id,resumeAt:pauseUntil,reason:retryCurrent?'current-song-retry-exhausted':'five-consecutive-skipped-songs'}));
     });
    }finally{clearInterval(monitor);console.info('Resource song:',JSON.stringify({jobId:job.id,trackId,elapsedMs:Date.now()-songStarted,interrupted:controller.signal.aborted}));}
   }
   await pool.query("UPDATE resource_search_jobs SET status='completed',current_title=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(track_ids) AND retry_completed>=COALESCE(jsonb_array_length(retry_track_ids),0)",[job.id]);
  }catch(error){console.error('Resource job runner:',error.message);}
  finally{if(lease){try{await lease.query('SELECT pg_advisory_unlock(742902)');}finally{lease.release();}}busy=false;}
 };
 const timer=setInterval(tick,tickIntervalMs);timer.unref();void tick();return timer;
}
