import {acceptTaskSubmission} from '../tasks/task-submission.mjs';
import {historyPolicy} from '../library/history.mjs';
import {enforceResourceStatus,resourceCheckEligible} from './resource-status.mjs';
import {randomUUID} from 'node:crypto';
import {transaction} from '../db/database.mjs';
import {validateLibrary} from '../library/library.mjs';
import {recordActivity} from '../accounts/audit.mjs';
import {applyVideoWeight} from '../../worker/video-weight.mjs';
import {searchPolicy} from '../../worker/search-policy.mjs';
import {inferVideoTags} from '../../shared/rules/tag-rules.mjs';
import {createVideoReader} from '../../worker/video-details.mjs';

export const unavailableTag='resource-unavailable';
export const resourceCheckSchema=`CREATE TABLE IF NOT EXISTS resource_check_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,checked integer NOT NULL DEFAULT 0,
 unavailable integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,
 current_title text,last_error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS resource_check_queue ON resource_check_jobs(created_at) WHERE status IN ('queued','running','paused');
 ALTER TABLE resource_check_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;`;

export function checkIdentity(value){
 try {
  const url=new URL(value),id=url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1];
  const part=url.searchParams.get('p')||'1';
  if(!['http:','https:'].includes(url.protocol)||!['www.bilibili.com','bilibili.com'].includes(url.hostname)||!id||!/^[1-9]\d{0,4}$/.test(part))return null;
  return {key:id,page:Number(part)};
 }catch{return null;}
}
export async function inspectVideo(key,{fetchImpl=fetch,signal,policy,concurrency=1}={}){
 if(!/^(BV[a-zA-Z0-9]{10}|av\d+)$/.test(key))throw Error('视频编号无效');
 const run=operation=>!policy?operation():concurrency>1&&policy.runConcurrent?policy.runConcurrent(operation,signal,{maxConcurrency:concurrency}):policy.run(operation,signal);
 const body=await createVideoReader({fetcher:fetchImpl,signal,run,timeoutMs:10000}).details(key,{allowUnavailable:true});
 if(body.code===62012)return {available:false,reason:'UP 主设置为仅自己可见',reasonCode:'owner_only',code:body.code};
 if([-404,62002,62004].includes(body.code))return {available:false,reason:'视频已删除或不可访问',code:body.code};
 if(body.code!==0||!body.data)throw Error('无法确认资源状态');
 const data=body.data;
 if(typeof data.state==='number'&&data.state!==0)return {available:false,reason:'视频当前不可访问',code:data.state};
 if(!Array.isArray(data.pages)||!data.pages.length||data.pages.some(p=>!Number.isInteger(p.page)||!Number.isFinite(Number(p.cid))||Number(p.cid)<=0))throw Error('视频分 P 信息不完整');
 const favorites=Number(data.stat?.favorite),publishedDate=Number(data.pubdate);
 if(data.stat?.favorite==null||!Number.isFinite(favorites)||favorites<0||!Number.isFinite(publishedDate)||publishedDate<=0)throw Error('视频评分数据不完整，请稍后重试');
 const weighted=applyVideoWeight({favorites,publishedDate,play:Number(data.stat?.view)||0,parts:data.pages});
 return {available:true,title:typeof data.title==='string'&&data.title.trim()?data.title:undefined,pages:data.pages.map(p=>({page:p.page,cid:String(p.cid),part:typeof p.part==='string'?p.part:undefined,duration:p.duration})),weighted};
}
const vocalTags=['on','off','vocal-unmarked','vocal-pending-confirmation'];
function refreshResourceTitle(data,video,result,page,target){
 if(!result.title||typeof page.part!=='string')return;
 const split=String(video.title||'').lastIndexOf(' / ');
 const previousTitle=video.sourceTitle??(split<0?video.title:video.title.slice(0,split));
 // Empty legacy part metadata is unknown, not an old title. Only a stored
 // nonempty part (or an actual composite display title) can establish a change.
 const compositePart=split>=0&&(!video.sourceTitle||video.title.startsWith(video.sourceTitle+' / '))?video.title.slice(split+3):undefined;
 const previousPart=video.sourcePartTitle?.trim()?video.sourcePartTitle:compositePart?.trim()?compositePart:undefined;
 const changed=previousTitle!==result.title||(previousPart!==undefined&&previousPart!==page.part)||target.page!==page.page||(video.resourceCheck?.cid&&String(video.resourceCheck.cid)!==String(page.cid));
 video.sourceTitle=result.title;video.sourcePartTitle=page.part;
 if(!changed)return;
 video.title=result.title+(result.pages.length>1?` / ${page.part||'P'+page.page}`:'');
 const version=data.versions.find(v=>v.id===video.songVersionId),track=data.tracks.find(t=>t.id===version?.trackId);
 const labels=inferVideoTags(result.title,page.part,video.url,track?[track.title,...track.aliases||[]]:[]);
 video.tagIds=video.tagIds.filter(id=>!vocalTags.includes(id));
 video.tagIds.push(...(labels.length?labels:['vocal-unmarked']));
 for(const id of video.tagIds.filter(id=>vocalTags.includes(id)))if(!data.tags.some(tag=>tag.id===id))data.tags.push({id,name:({on:'On Vocal',off:'Off Vocal','vocal-unmarked':'未标注Vocal'})[id],scope:'video',category:'人声'});
}
export function applyResourceInspection(data,item,result,checkedAt=new Date().toISOString(),{byId=new Map(data.videos.map(v=>[v.id,v])),enforce=true}={}){
 let checked=0,unavailable=0,skipped=0;
 for(const target of item.resources){
  const video=byId.get(target.videoId);
  if(!video||video.url!==target.url){skipped++;continue;}
  // CID follows the same audio when an uploader reorders On/Off Vocal pages.
  // If that CID was replaced, inspect the current page and discard old labels.
  const oldCid=video.resourceCheck?.cid;
  const page=result.available&&(oldCid&&result.pages.find(p=>String(p.cid)===String(oldCid))||result.pages.find(p=>p.page===target.page));
  const available=!!page;
  const unavailableAt=video.resourceCheck?.unavailableAt|| (video.resourceCheck?.status==='unavailable'?video.resourceCheck.checkedAt:null);
  video.tagIds=video.tagIds.filter(id=>id!==unavailableTag);
  if(available){
   refreshResourceTitle(data,video,result,page,target);
   if(page.page!==target.page){const url=new URL(video.url);url.searchParams.set('p',String(page.page));video.url=url.href;}
  }
  video.available=available;
  video.resourceCheck={checkedAt,status:available?'available':'unavailable',reason:available?'':result.available?'所选分 P 不存在':result.reason};
  if(!result.available){
   if(result.reasonCode)video.resourceCheck.reasonCode=result.reasonCode;
   if(Number.isInteger(result.code))video.resourceCheck.upstreamCode=result.code;
  }
  if(available){
   checked++;
   video.resourceCheck.cid=page.cid;
   if(result.weighted){video.priority=result.weighted.videoWeight;video.weightMetadata=result.weighted.weightMetadata;}
  }else{unavailable++;video.tagIds.push(unavailableTag);video.resourceCheck.unavailableAt=unavailableAt||checkedAt;}
 }
 if(unavailable&&!data.tags.some(t=>t.id===unavailableTag))data.tags.push({id:unavailableTag,name:'资源不可用',scope:'video',category:'资源状态'});
 if(enforce)enforceResourceStatus(data,checkedAt);
 return {checked,unavailable,skipped};
}
export function publicResourceCheck(row){const remaining=Math.max(0,row.items.length-row.completed),average=row.completed&&row.elapsed_seconds>0?row.elapsed_seconds/row.completed:5;return {id:row.id,status:row.status,total:row.items.reduce((n,i)=>n+i.resources.length,0),groups:row.items.length,completedGroups:row.completed,estimated_seconds:['completed','cancelled'].includes(row.status)?0:Math.ceil(remaining*Math.max(.1,average)),estimate_provisional:!(row.completed&&row.elapsed_seconds>0),checked:row.checked,unavailable:row.unavailable,failed:row.failed,skipped:row.skipped,current_title:row.current_title,last_error:row.last_error};}
export async function createResourceCheck(pool,videoIds,actor,requestId){
 if(!Array.isArray(videoIds)||!videoIds.length||videoIds.length>20000||videoIds.some(id=>typeof id!=='string'||!id||id.length>200))throw Object.assign(Error('请选择资源'),{status:400});
 return acceptTaskSubmission(pool,{requestId,actor,kind:'check',intent:[...new Set(videoIds)]},async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742914)');
  const data=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
  const byId=new Map((data?.videos||[]).map(v=>[v.id,v])),selected=[...new Set(videoIds)];
  if(selected.some(id=>!byId.has(id)))throw Object.assign(Error('选中资源尚未保存，请先保存编辑内容'),{status:400});
  const active=(await client.query("SELECT * FROM resource_check_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE")).rows;
  const occupied=new Set(active.flatMap(j=>j.items.flatMap(i=>i.resources.map(r=>r.videoId))));
  const groups=new Map();
  for(const id of selected){
   if(occupied.has(id))continue;
   const video=byId.get(id);if(!resourceCheckEligible(video))continue;
   const identity=checkIdentity(video.url);if(!identity)continue;
   const item=groups.get(identity.key)||{key:identity.key,title:video.title,resources:[]};
   item.resources.push({videoId:id,url:video.url,page:identity.page});groups.set(identity.key,item);
  }
  if(!groups.size){const existing=active.find(j=>j.items.some(i=>i.resources.some(r=>selected.includes(r.videoId))));if(existing)return publicResourceCheck(existing);throw Object.assign(Error('没有可检查的 Bilibili 资源'),{status:400});}
  if(active.length){
   const target=active[0],items=structuredClone(target.items);
   for(const group of groups.values()){
    const existing=items.find((item,index)=>index>=target.completed&&item.key===group.key);
    if(existing)existing.resources.push(...group.resources);else items.push(group);
   }
   await client.query('UPDATE resource_check_jobs SET items=$2,updated_at=now() WHERE id=$1',[target.id,JSON.stringify(items)]);
   await recordActivity(client,actor,'resource-check.merge',{jobId:target.id,added:selected.filter(id=>!occupied.has(id)).length});
   return publicResourceCheck({...target,items});
  }
  const row=(await client.query('INSERT INTO resource_check_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *',[randomUUID(),JSON.stringify([...groups.values()]),JSON.stringify(actor)])).rows[0];
  await recordActivity(client,actor,'resource-check.submit',{jobId:row.id,groups:groups.size});return publicResourceCheck(row);
 },async(client,id)=>{const row=(await client.query('SELECT * FROM resource_check_jobs WHERE id=$1',[id])).rows[0];return row&&publicResourceCheck(row);});
}
export async function listResourceChecks(pool){return {jobs:(await pool.query("SELECT * FROM resource_check_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12")).rows.map(publicResourceCheck)};}
export async function cancelResourceCheck(pool,id){
 if(typeof id!=='string'||!id)throw Object.assign(Error('任务 ID 无效'),{status:400});
 const row=(await pool.query("UPDATE resource_check_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(Error('任务已结束或不存在'),{status:404});return publicResourceCheck(row);
}
export async function finishResourceCheck(pool,job,item,result){
 return finishResourceCheckBatch(pool,job,[{index:job.completed??0,key:item.key,result}],Math.max(0,Number(result.elapsedSeconds)||0));
}
export async function finishResourceCheckBatch(pool,job,entries,elapsedSeconds=0){
 return transaction(pool,async client=>{
  const current=(await client.query('SELECT * FROM resource_check_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
  if(!['running','paused'].includes(current?.status))return {committed:0,status:current?.status};
  const accepted=[];
  for(const entry of entries){if(entry.index!==current.completed+accepted.length||current.items[entry.index]?.key!==entry.key)break;accepted.push(entry);}
  if(!accepted.length)return {committed:0,status:current.status};
  const counts={checked:0,unavailable:0,skipped:0};let failed=0,lastError=null,version;
  for(const entry of accepted)counts.skipped+=entry.result.skipped||0;
  const successful=accepted.filter(entry=>!entry.result.error&&!entry.result.skip);
  if(successful.length){
   const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
   const data=structuredClone(row.data),byId=new Map(data.videos.map(v=>[v.id,v]));
   for(const entry of successful){const item={...current.items[entry.index],resources:current.items[entry.index].resources.filter(target=>resourceCheckEligible(byId.get(target.videoId)))};counts.skipped+=current.items[entry.index].resources.length-item.resources.length;const added=applyResourceInspection(data,item,entry.result,entry.checkedAt,{byId,enforce:false});for(const name of Object.keys(counts))counts[name]+=added[name];}
   if(counts.checked+counts.unavailable){
    enforceResourceStatus(data);validateLibrary(data);version=randomUUID();
    // Copy the already locked library inside PostgreSQL, rather than sending
    // its 12+ MiB JSON back again for the throttled history check.
    await client.query(`INSERT INTO library_history(version,data)
     SELECT version,data FROM library_state WHERE id='main' AND version=$1
     AND NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at>now()-($2*interval '1 second'))
     ON CONFLICT DO NOTHING`,[row.version,historyPolicy.backgroundIntervalSeconds]);
    await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
    await recordActivity(client,current.actor,'resource-check.result',{jobId:job.id,key:accepted.length===1?accepted[0].key:undefined,keys:accepted.map(entry=>entry.key),groups:accepted.length,...counts,version});
   }
  }
  for(const entry of accepted)if(entry.result.error){failed+=current.items[entry.index].resources.length;lastError=entry.result.error;}
  await client.query("UPDATE resource_check_jobs SET completed=completed+$2,checked=checked+$3,unavailable=unavailable+$4,failed=failed+$5,skipped=skipped+$6,last_error=$7,elapsed_seconds=elapsed_seconds+$8,current_title=NULL,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE status END,updated_at=now() WHERE id=$1",[job.id,accepted.length,counts.checked,counts.unavailable,failed,counts.skipped,lastError,Math.max(0,elapsedSeconds)]);
  return {committed:accepted.length,completed:current.completed+accepted.length,status:current.completed+accepted.length>=current.items.length?'completed':current.status};
 });
}
const scanSleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function runResourceCheckWindow(pool,job,{inspect=inspectVideo,policy=searchPolicy,concurrency=1,batchSize=20,flushIntervalMs=10000,controlIntervalMs=250,signal}={}){
 const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 concurrency=concurrency===2?2:1;batchSize=Math.min(20,Math.max(1,Math.trunc(batchSize)||20));flushIntervalMs=Math.max(1,Number(flushIntervalMs)||10000);
 const start=job.completed,end=Math.min(job.items.length,start+batchSize),ready=new Map();
 const unavailableRows=(await pool.query("SELECT video FROM library_state CROSS JOIN LATERAL jsonb_array_elements(data->'videos') AS resources(video) WHERE library_state.id='main' AND (video->>'available'='false' OR video->'resourceCheck'->>'status'='unavailable' OR video->'tagIds' ? 'resource-unavailable')")).rows;
 const unavailableIds=new Set(unavailableRows.filter(row=>!resourceCheckEligible(row.video)).map(row=>row.video.id));
 let next=start,cursor=start,lastFlush=Date.now(),done=false,stopped=false;
 const worker=async()=>{
  while(next<end&&!stopped&&!controller.signal.aborted){
   const index=next++,item=job.items[index];
   if(item.resources.every(target=>unavailableIds.has(target.videoId))){ready.set(index,{index,key:item.key,result:{skip:true,skipped:item.resources.length}});continue;}
   try{
    const operation=()=>inspect(item.key,{signal:controller.signal});
    // The real inspector admits each upstream request itself, including fallback
    // preparation. Wrapping it again in the same policy would deadlock.
    const result=inspect===inspectVideo?await inspect(item.key,{signal:controller.signal,policy,concurrency}):concurrency>1&&policy.runConcurrent?await policy.runConcurrent(operation,controller.signal,{maxConcurrency:concurrency}):await policy.run(operation,controller.signal);
    if(!controller.signal.aborted)ready.set(index,{index,key:item.key,result,checkedAt:new Date().toISOString()});
   }catch(error){if(!controller.signal.aborted)ready.set(index,{index,key:item.key,result:{error:error.message||'检测失败，请稍后重试'}});}
  }
 };
 const workers=Promise.all(Array.from({length:Math.min(2,Math.max(1,concurrency))},worker)).finally(()=>{done=true;});
 try{
  while(!done||ready.size){
   const state=(await pool.query('SELECT status FROM resource_check_jobs WHERE id=$1',[job.id])).rows[0];
   if(!['running','queued'].includes(state?.status)){stopped=true;controller.abort();}
   const prefix=[];for(let index=cursor;ready.has(index);index++)prefix.push(ready.get(index));
   if(prefix.length&&(done||stopped||prefix.length>=batchSize||Date.now()-lastFlush>=flushIntervalMs)){
    const result=await finishResourceCheckBatch(pool,job,prefix,(Date.now()-lastFlush)/1000);
    if(!result.committed){stopped=true;controller.abort();ready.clear();}
    else{for(const entry of prefix)ready.delete(entry.index);cursor+=result.committed;lastFlush=Date.now();}
   }
   if(done&&!ready.has(cursor)){ready.clear();break;}
   if(!done)await Promise.race([workers,scanSleep(controlIntervalMs)]);
  }
  await workers;return {completed:cursor,stopped};
 }finally{controller.abort();await workers;signal?.removeEventListener('abort',abort);}
}
export function startResourceCheckRunner(pool,{inspect=inspectVideo,policy=searchPolicy,tickIntervalMs=2000,concurrency=Number(process.env.RESOURCE_CHECK_CONCURRENCY||1),batchSize=20,flushIntervalMs=10000,controlIntervalMs=250}={}){
 let busy=false,stopping=false,controller;
 const tick=async()=>{
  if(busy||stopping)return;busy=true;let lease,locked=false;
  try{
   lease=await pool.connect();locked=(await lease.query('SELECT pg_try_advisory_lock(742915) AS locked')).rows[0]?.locked;if(!locked)return;
   controller=new AbortController();
   while(!stopping){
    const job=(await lease.query("SELECT * FROM resource_check_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1")).rows[0];if(!job)return;
    const item=job.items[job.completed];if(!item)return;
    const claimed=(await lease.query("UPDATE resource_check_jobs SET status='running',current_title=$2,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",[job.id,item.title])).rows[0];if(!claimed)continue;
    const result=await runResourceCheckWindow(pool,job,{inspect,policy,concurrency,batchSize,flushIntervalMs,controlIntervalMs,signal:controller.signal});
    if(result.stopped)return;
   }
  }catch(error){console.error('Resource check:',error.message);}
  finally{try{if(locked)await lease.query('SELECT pg_advisory_unlock(742915)');}catch(error){console.error('Resource check lease:',error.message);}finally{lease?.release();busy=false;}}
 };
 const timer=setInterval(()=>void tick(),tickIntervalMs);timer.unref();timer.stop=()=>{stopping=true;clearInterval(timer);controller?.abort();};void tick();return timer;
}

export async function setResourceCheckPaused(pool,id,paused){
 if(typeof id!=='string'||!id)throw Object.assign(Error('任务 ID 无效'),{status:400});
 const row=(await pool.query(paused
  ? "UPDATE resource_check_jobs SET status='paused',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
  : "UPDATE resource_check_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(Error('任务状态已改变，请刷新后重试'),{status:409});
 return publicResourceCheck(row);
}
