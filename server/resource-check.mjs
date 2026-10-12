import {saveHistorySnapshot} from './history.mjs';
import {enforceResourceStatus} from './resource-status.mjs';
import {randomUUID} from 'node:crypto';
import {transaction} from './database.mjs';
import {validateLibrary} from './library.mjs';
import {recordActivity} from './audit.mjs';
import {applyVideoWeight} from '../worker/video-weight.mjs';
import {searchPolicy} from '../worker/search-policy.mjs';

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
export async function inspectVideo(key,{fetchImpl=fetch,signal}={}){
 if(!/^(BV[a-zA-Z0-9]{10}|av\d+)$/.test(key))throw Error('视频编号无效');
 const params=new URLSearchParams(key.startsWith('BV')?{bvid:key}:{aid:key.slice(2)});
 const response=await fetchImpl('https://api.bilibili.com/x/web-interface/view?'+params,{
  redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),
  headers:{Referer:'https://www.bilibili.com/','User-Agent':'Mozilla/5.0'}
 });
 const body=await response.json();
 if(!response.ok||[-352,-412,-509].includes(body.code)||body.data?.v_voucher)throw Object.assign(Error('平台暂时拒绝检查，请稍后重试'),{searchRejected:[412,429].includes(response.status)||[-352,-412,-509].includes(body.code)||!!body.data?.v_voucher});
 if([-404,62002,62004].includes(body.code))return {available:false,reason:'视频已删除或不可访问',code:body.code};
 if(body.code!==0||!body.data)throw Error('无法确认资源状态');
 const data=body.data;
 if(typeof data.state==='number'&&data.state!==0)return {available:false,reason:'视频当前不可访问',code:data.state};
 if(!Array.isArray(data.pages)||!data.pages.length||data.pages.some(p=>!Number.isInteger(p.page)||!Number.isFinite(Number(p.cid))||Number(p.cid)<=0))throw Error('视频分 P 信息不完整');
 const favorites=Number(data.stat?.favorite),publishedDate=Number(data.pubdate);
 if(data.stat?.favorite==null||!Number.isFinite(favorites)||favorites<0||!Number.isFinite(publishedDate)||publishedDate<=0)throw Error('视频评分数据不完整，请稍后重试');
 const weighted=applyVideoWeight({favorites,publishedDate,play:Number(data.stat?.view)||0,parts:data.pages});
 return {available:true,pages:data.pages.map(p=>({page:p.page,cid:String(p.cid)})),weighted};
}
export function applyResourceInspection(data,item,result,checkedAt=new Date().toISOString()){
 const byId=new Map(data.videos.map(v=>[v.id,v]));let checked=0,unavailable=0,skipped=0;
 for(const target of item.resources){
  const video=byId.get(target.videoId);
  if(!video||video.url!==target.url){skipped++;continue;}
  const page=result.available&&result.pages.find(p=>p.page===target.page);
  const available=!!page;
  const unavailableAt=video.resourceCheck?.unavailableAt|| (video.resourceCheck?.status==='unavailable'?video.resourceCheck.checkedAt:null);
  video.tagIds=video.tagIds.filter(id=>id!==unavailableTag);
  video.available=available;
  video.resourceCheck={checkedAt,status:available?'available':'unavailable',reason:available?'':result.available?'所选分 P 不存在':result.reason};
  if(available){
   checked++;
   video.resourceCheck.cid=page.cid;
   if(result.weighted){video.priority=result.weighted.videoWeight;video.weightMetadata=result.weighted.weightMetadata;}
  }else{unavailable++;video.tagIds.push(unavailableTag);video.resourceCheck.unavailableAt=unavailableAt||checkedAt;}
 }
 if(unavailable&&!data.tags.some(t=>t.id===unavailableTag))data.tags.push({id:unavailableTag,name:'资源不可用',scope:'video',category:'资源状态'});
 enforceResourceStatus(data,checkedAt);
 return {checked,unavailable,skipped};
}
export function publicResourceCheck(row){const remaining=Math.max(0,row.items.length-row.completed),average=row.completed&&row.elapsed_seconds>0?row.elapsed_seconds/row.completed:5;return {id:row.id,status:row.status,total:row.items.reduce((n,i)=>n+i.resources.length,0),groups:row.items.length,completedGroups:row.completed,estimated_seconds:['completed','cancelled'].includes(row.status)?0:Math.ceil(remaining*Math.max(2,average)),estimate_provisional:!(row.completed&&row.elapsed_seconds>0),checked:row.checked,unavailable:row.unavailable,failed:row.failed,skipped:row.skipped,current_title:row.current_title,last_error:row.last_error};}
export async function createResourceCheck(pool,videoIds,actor){
 if(!Array.isArray(videoIds)||!videoIds.length||videoIds.length>20000||videoIds.some(id=>typeof id!=='string'||!id||id.length>200))throw Object.assign(Error('请选择资源'),{status:400});
 return transaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742914)');
  const data=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
  const byId=new Map((data?.videos||[]).map(v=>[v.id,v])),selected=[...new Set(videoIds)];
  if(selected.some(id=>!byId.has(id)))throw Object.assign(Error('选中资源尚未保存，请先保存编辑内容'),{status:400});
  const active=(await client.query("SELECT * FROM resource_check_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE")).rows;
  const occupied=new Set(active.flatMap(j=>j.items.flatMap(i=>i.resources.map(r=>r.videoId))));
  const groups=new Map();
  for(const id of selected){
   if(occupied.has(id))continue;
   const video=byId.get(id),identity=checkIdentity(video.url);if(!identity)continue;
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
 });
}
export async function listResourceChecks(pool){return {jobs:(await pool.query("SELECT * FROM resource_check_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12")).rows.map(publicResourceCheck)};}
export async function cancelResourceCheck(pool,id){
 if(typeof id!=='string'||!id)throw Object.assign(Error('任务 ID 无效'),{status:400});
 const row=(await pool.query("UPDATE resource_check_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(Error('任务已结束或不存在'),{status:404});return publicResourceCheck(row);
}
export async function finishResourceCheck(pool,job,item,result){
 return transaction(pool,async client=>{
  const current=(await client.query('SELECT * FROM resource_check_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
  if(!['running','paused'].includes(current?.status)||current.items[current.completed]?.key!==item.key)return;
  item=current.items[current.completed];
  let counts={checked:0,unavailable:0,skipped:0},failed=0;
  if(result.error){failed=item.resources.length;}else{
   const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
   const data=structuredClone(row.data);counts=applyResourceInspection(data,item,result);
   if(counts.checked+counts.unavailable){
    validateLibrary(data);const version=randomUUID();
    await saveHistorySnapshot(client,row.version,row.data,{background:true});
    await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
    await recordActivity(client,current.actor,'resource-check.result',{jobId:job.id,key:item.key,...counts,version});
   }
  }
  await client.query("UPDATE resource_check_jobs SET completed=completed+1,checked=checked+$2,unavailable=unavailable+$3,failed=failed+$4,skipped=skipped+$5,last_error=$6,elapsed_seconds=elapsed_seconds+$7,current_title=NULL,status=CASE WHEN completed+1>=jsonb_array_length(items) THEN 'completed' ELSE status END,updated_at=now() WHERE id=$1",[job.id,counts.checked,counts.unavailable,failed,counts.skipped,result.error||null,Math.max(0,Number(result.elapsedSeconds)||0)]);
 });
}
export function startResourceCheckRunner(pool,{inspect=inspectVideo,policy=searchPolicy,tickIntervalMs=2000}={}){
 let busy=false;
 const tick=async()=>{
  if(busy)return;busy=true;let lease,locked=false;
  try{
   lease=await pool.connect();locked=(await lease.query('SELECT pg_try_advisory_lock(742915) AS locked')).rows[0]?.locked;if(!locked)return;
   const job=(await lease.query("SELECT * FROM resource_check_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1")).rows[0];if(!job)return;
   const item=job.items[job.completed];if(!item)return;
   const claimed=(await lease.query("UPDATE resource_check_jobs SET status='running',current_title=$2,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",[job.id,item.title])).rows[0];if(!claimed)return;
   const started=Date.now();let result;try{result=await policy.run(()=>inspect(item.key));}catch(error){result={error:error.message||'检测失败，请稍后重试'};}result.elapsedSeconds=(Date.now()-started)/1000+tickIntervalMs/1000;
   await finishResourceCheck(pool,job,item,result);
  }catch(error){console.error('Resource check:',error.message);}
  finally{try{if(locked)await lease.query('SELECT pg_advisory_unlock(742915)');}catch(error){console.error('Resource check lease:',error.message);}finally{lease?.release();busy=false;}}
 };
 const timer=setInterval(()=>void tick(),tickIntervalMs);timer.unref();void tick();return timer;
}

export async function setResourceCheckPaused(pool,id,paused){
 if(typeof id!=='string'||!id)throw Object.assign(Error('任务 ID 无效'),{status:400});
 const row=(await pool.query(paused
  ? "UPDATE resource_check_jobs SET status='paused',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
  : "UPDATE resource_check_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",[id])).rows[0];
 if(!row)throw Object.assign(Error('任务状态已改变，请刷新后重试'),{status:409});
 return publicResourceCheck(row);
}
