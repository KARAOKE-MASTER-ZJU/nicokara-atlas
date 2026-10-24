import {createKtvClient} from './ktv.mjs';
import {transaction} from '../db/database.mjs';
import {isDeepStrictEqual} from 'node:util';
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=(message,status=400)=>Object.assign(Error(message),{status});
export const KTV_BATCH_CONCURRENCY=1;
export const ktvBatchSchema=`CREATE TABLE IF NOT EXISTS ktv_batches(
 id uuid PRIMARY KEY,items jsonb NOT NULL,status text NOT NULL DEFAULT 'queued',
 completed integer NOT NULL DEFAULT 0,succeeded integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0,results jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS ktv_batch_queue ON ktv_batches(created_at) WHERE status IN ('queued','running');
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS item_attempts jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS resource_error jsonb;`;
export function publicKtvBatch(row){
 return {id:row.id,status:row.status,total:row.items.length,completed:row.completed,succeeded:row.succeeded,failed:row.failed,results:[...row.results].sort((a,b)=>a.index-b.index),...(row.resource_error?{resourceError:row.resource_error}:{})};
}
export async function readKtvBatch(pool,id){
 if(!uuidPattern.test(id||''))throw fail('批量点歌任务编号无效');
 const row=(await pool.query('SELECT * FROM ktv_batches WHERE id=$1',[id])).rows[0];
 if(!row)throw fail('批量点歌任务不存在',404);
 return publicKtvBatch(row);
}
export async function createKtvBatch(pool,input,ktv=createKtvClient()){
 if(!input||!uuidPattern.test(input.id||'')||!Array.isArray(input.items)||!input.items.length||input.items.length>1000)throw fail('请选择 1 到 1000 首歌曲');
 const items=input.items.map(item=>{const prepared=ktv.prepare(item);return {roomId:prepared.roomId,uuid:prepared.uuid,requestId:prepared.requestId,...(prepared.allowUnverified === true ? {allowUnverified:true} : {}),...(prepared.skipResourceCheck === true ? {skipResourceCheck:true} : {}),song:prepared.song};});
 if(items.some(item=>item.roomId!==items[0].roomId||item.uuid!==items[0].uuid)||new Set(items.map(item=>item.song.id)).size!==items.length||new Set(items.map(item=>item.requestId)).size!==items.length)throw fail('歌曲必须属于同一房间，且不能包含重复请求');
 return transaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742917)');
  const previous=(await client.query('SELECT * FROM ktv_batches WHERE id=$1',[input.id])).rows[0];
  if(previous){if(!isDeepStrictEqual(previous.items,items))throw fail('同一任务编号不能提交不同歌曲',409);return publicKtvBatch(previous);}
  const count=(await client.query("SELECT count(*)::int AS n FROM ktv_batches WHERE status IN ('queued','running','awaiting_confirmation')")).rows[0].n;
  if(count>=100)throw fail('点歌队列繁忙，请稍后重试',429);
  return publicKtvBatch((await client.query('INSERT INTO ktv_batches(id,items) VALUES($1,$2) RETURNING *',[input.id,JSON.stringify(items)])).rows[0]);
 });
}
export async function resumeKtvBatch(pool,input) {
 if(!uuidPattern.test(input?.id||'')||typeof input.skipResourceCheck!=='boolean')throw fail('批量点歌确认参数无效');
 return transaction(pool,async client=>{
  const job=(await client.query('SELECT * FROM ktv_batches WHERE id=$1 FOR UPDATE',[input.id])).rows[0];
  if(!job)throw fail('批量点歌任务不存在',404);
  if(job.status!=='awaiting_confirmation')return publicKtvBatch(job);
  if(input.skipResourceCheck){
   const items=job.items.map(item=>({...item,skipResourceCheck:true}));
   await client.query("UPDATE ktv_batches SET items=$2,resource_error=NULL,status='queued',updated_at=now() WHERE id=$1",[job.id,JSON.stringify(items)]);
  }else{
   const result={...job.resource_error,success:false,songId:job.items[job.resource_error.index].song.id};
   await client.query("UPDATE ktv_batches SET resource_error=NULL,completed=completed+1,failed=failed+1,results=results||$2::jsonb,status=CASE WHEN completed+1>=jsonb_array_length(items) THEN 'completed' ELSE 'queued' END,updated_at=now() WHERE id=$1",[job.id,JSON.stringify([result])]);
  }
  return publicKtvBatch((await client.query('SELECT * FROM ktv_batches WHERE id=$1',[job.id])).rows[0]);
 });
}
// The platform accepts one song per request. Submit in selection order and finish
// retries for each song before starting the next one.
export async function runKtvBatchStep(pool,{ktv=createKtvClient()}={}){
 const client=await pool.connect();let locked=false;
 try{
  locked=(await client.query('SELECT pg_try_advisory_lock(742918) AS locked')).rows[0]?.locked;if(!locked)return;
  const job=(await client.query("SELECT * FROM ktv_batches WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1")).rows[0];if(!job)return;
  if(job.completed>=job.items.length){await client.query("UPDATE ktv_batches SET status='completed',updated_at=now() WHERE id=$1",[job.id]);return;}
  const finished=new Set(job.results.map(result=>result.index));
  const indices=job.items.map((_,index)=>index).filter(index=>!finished.has(index));
  const checkpoint=async results=>{
   if(!results.length)return;
   const succeeded=results.filter(result=>result.success).length;
   await client.query("UPDATE ktv_batches SET completed=completed+$2,succeeded=succeeded+$3,failed=failed+$4,attempts=0,results=results||$5::jsonb,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE 'running' END,updated_at=now() WHERE id=$1",[job.id,results.length,succeeded,results.length-succeeded,JSON.stringify(results)]);
   results.forEach(result=>finished.add(result.index));
  };
  const stopRemaining=()=>checkpoint(indices.filter(index=>!finished.has(index)).map(index=>({index,success:false,songId:job.items[index].song.id,message:'房间已更换，停止后续点歌',code:'KTV_ROOM_CHANGED'})));
  // A restart after the room-change checkpoint must not resume the remaining songs.
  if(job.results.some(result=>result.code==='KTV_ROOM_CHANGED')){await stopRemaining();return;}
  const selected=indices.slice(0,KTV_BATCH_CONCURRENCY),attempts={...job.item_attempts};
  for(const index of selected)attempts[index]=(attempts[index]??(index===job.completed?job.attempts:0))+1;
  await client.query("UPDATE ktv_batches SET status='running',attempts=0,item_attempts=$2::jsonb,updated_at=now() WHERE id=$1",[job.id,JSON.stringify(attempts)]);
  let roomChanged=false;
  const settled=await Promise.allSettled(selected.map(async index=>{
   const item=job.items[index];let result;
   try{const added=await ktv.add(item);if(!added?.success)throw fail('点歌未成功',502);result={index,success:true,songId:item.song.id};}
   catch(error){
    if(error.code==='KTV_UNCERTAIN'&&attempts[index]<3)return;
    if(['KTV_RESOURCE_UNVERIFIED','KTV_RESOURCE_INVALID'].includes(error.code)){
     await client.query("UPDATE ktv_batches SET status='awaiting_confirmation',resource_error=$2,updated_at=now() WHERE id=$1",[job.id,JSON.stringify({index,code:error.code,message:String(error.message||'资源检查失败').slice(0,300)})]);
     return;
    }
    if(error.code==='KTV_ROOM_CHANGED')roomChanged=true;
    result={index,success:false,songId:item.song.id,message:String(error.message||'点歌失败').slice(0,300),code:error.code||null};
   }
   await checkpoint([result]);
  }));
  // Do not release the advisory lock while another request/checkpoint is in flight.
  const rejected=settled.find(result=>result.status==='rejected');if(rejected)throw rejected.reason;
  if(roomChanged)await stopRemaining();
 }finally{try{if(locked)await client.query('SELECT pg_advisory_unlock(742918)');}finally{client.release();}}
}
export function startKtvBatchRunner(pool,{ktv=createKtvClient(),intervalMs=1000}={}){
 let busy=false,lastFinished=0;
 const tick=async()=>{if(busy||Date.now()-lastFinished<intervalMs)return;busy=true;try{await runKtvBatchStep(pool,{ktv});}catch(error){console.error('KTV batch:',error.message);}finally{lastFinished=Date.now();busy=false;}};
 const timer=setInterval(()=>void tick(),intervalMs);timer.unref();void tick();return timer;
}
