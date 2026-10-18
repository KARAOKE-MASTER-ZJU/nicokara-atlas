import test from 'node:test';
import assert from 'node:assert/strict';
import {runResourceCheckWindow,finishResourceCheckBatch,startResourceCheckRunner,publicResourceCheck,inspectVideo} from './resource-check.mjs';
import {AdaptiveSearchPolicy} from '../../worker/search-policy.mjs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function fixture(size=20){
 const videos=Array.from({length:size},(_,i)=>({id:'v'+i,songVersionId:'version',title:'test',url:`https://www.bilibili.com/video/BV${String(i).padStart(10,'0')}/`,tagIds:[],priority:0}));
 let data={tags:[],tracks:[{id:'track',title:'test',aliases:[],tagIds:[]}],versions:[{id:'version',trackId:'track',displayName:'test',tagIds:[]}],videos};
 const job={id:'job',status:'running',completed:0,checked:0,unavailable:0,failed:0,skipped:0,elapsed_seconds:0,items:videos.map(v=>({key:v.url.split('/')[4],title:v.title,resources:[{videoId:v.id,url:v.url,page:1}]}))};
 let writes=0,rollbacks=0,backup,failWrite=false;
 const query=async(sql,args=[])=>{
  if(sql==='BEGIN'){backup=structuredClone({job,data,writes});return{rows:[]};}
  if(sql==='ROLLBACK'){Object.assign(job,backup.job);data=backup.data;writes=backup.writes;rollbacks++;return{rows:[]};}
  if(sql.startsWith('SELECT pg_try'))return{rows:[{locked:true}]};
  if(sql.startsWith('SELECT * FROM resource_check_jobs'))return{rows:job.status==='completed'&&sql.includes("status IN")?[]:[structuredClone(job)]};
  if(sql.startsWith('SELECT status'))return{rows:[{status:job.status}]};
  if(sql.startsWith('SELECT data,version'))return{rows:[{data:structuredClone(data),version:'old'}]};
  if(sql.startsWith("SELECT video->>'id'"))return{rows:data.videos.filter(v=>v.available===false||v.resourceCheck?.status==='unavailable'||v.tagIds.includes('resource-unavailable')).map(v=>({id:v.id}))};
  if(sql.startsWith('UPDATE library_state')){if(failWrite)throw Error('injected transaction failure');data=structuredClone(args[0]);writes++;}
  if(sql.startsWith('UPDATE resource_check_jobs SET completed')){job.completed+=args[1];job.checked+=args[2];job.unavailable+=args[3];job.failed+=args[4];job.skipped+=args[5];job.elapsed_seconds+=args[7];if(job.completed>=job.items.length)job.status='completed';}
  if(sql.startsWith("UPDATE resource_check_jobs SET status='running'"))return{rows:[{id:job.id}]};
  return{rows:[]};
 };
 return{job,pool:{query,connect:async()=>({query,release(){}})},data:()=>data,writes:()=>writes,fail:()=>{failWrite=true;},recover:()=>{failWrite=false;},rollbacks:()=>rollbacks};
}
const success=()=>({available:true,pages:[{page:1,cid:'123'}],weighted:{videoWeight:99,weightMetadata:{favorites:100}}});
const immediate={run:fn=>fn(),runConcurrent:fn=>fn()};
test('previously queued unavailable archives advance without network requests',async()=>{
 const f=fixture(3);f.data().videos[0].available=false;f.data().videos[1].tagIds=['resource-unavailable'];
 let calls=0;
 await runResourceCheckWindow(f.pool,structuredClone(f.job),{policy:immediate,inspect:async()=>{calls++;return success();}});
 assert.equal(calls,1);assert.equal(f.job.skipped,2);assert.equal(f.job.checked,1);assert.equal(f.job.completed,3);
});
test('20 ordered or out-of-order results save once and preserve a concurrent manual edit',async()=>{
 const f=fixture();f.data().tracks[0].title='manual edit';let active=0,peak=0;
 await runResourceCheckWindow(f.pool,structuredClone(f.job),{policy:immediate,concurrency:2,inspect:async key=>{active++;peak=Math.max(peak,active);await sleep(Number(key.slice(-1))%2?1:4);active--;return success();},controlIntervalMs:1});
 assert.equal(peak,2);assert.equal(f.job.completed,20);assert.equal(f.writes(),1);assert.equal(f.data().tracks[0].title,'manual edit');assert(f.data().videos.every(v=>v.priority===99));
});
test('time-based flush commits ready prefix while another inspection remains in flight',async()=>{
 const f=fixture(2);let release;const blocked=new Promise(r=>release=r);
 const running=runResourceCheckWindow(f.pool,structuredClone(f.job),{policy:immediate,concurrency:2,flushIntervalMs:10,controlIntervalMs:1,inspect:async key=>{if(key===f.job.items[1].key)await blocked;return success();}});
 for(let i=0;i<100&&f.job.completed<1;i++)await sleep(2);
 assert.equal(f.job.completed,1);release();await running;assert.equal(f.job.completed,2);assert.equal(f.writes(),2);
});
test('cancel drops buffered results; pause retains uncommitted cursor for restart',async()=>{
 for(const status of ['cancelled','paused']){
  const f=fixture(4);let started=0;
  await runResourceCheckWindow(f.pool,structuredClone(f.job),{policy:immediate,concurrency:2,controlIntervalMs:1,inspect:async(_key,{signal})=>{started++;if(started===1)f.job.status=status;await sleep(5);signal.throwIfAborted();return success();}});
  assert.equal(f.job.completed,0);assert.equal(f.writes(),0);
  if(status==='paused'){f.job.status='running';await runResourceCheckWindow(f.pool,structuredClone(f.job),{policy:immediate,inspect:async()=>success()});assert.equal(f.job.completed,4);}
 }
});
test('failed batch transaction changes neither library nor cursor; retry succeeds',async()=>{
 const f=fixture(2),entries=f.job.items.map((item,index)=>({index,key:item.key,result:success()}));f.fail();
 await assert.rejects(finishResourceCheckBatch(f.pool,f.job,entries),/transaction failure/);assert.equal(f.job.completed,0);assert.equal(f.writes(),0);assert.equal(f.rollbacks(),1);
 f.recover();await finishResourceCheckBatch(f.pool,f.job,entries);assert.equal(f.job.completed,2);assert.equal(f.writes(),1);
});
test('batched results use latest URL and merge newly added resources of the same archive',async()=>{
 const f=fixture(2),entries=f.job.items.map((item,index)=>({index,key:item.key,result:success()}));
 f.data().videos[0].url+='?p=2';const extra={...f.data().videos[1],id:'extra'};f.data().videos.push(extra);f.job.items[1].resources.push({videoId:extra.id,url:extra.url,page:1});
 await finishResourceCheckBatch(f.pool,f.job,entries);assert.equal(f.job.skipped,1);assert.equal(f.job.checked,2);assert.equal(f.data().videos[0].priority,0);assert.equal(f.data().videos[2].priority,99);
});
test('continuous runner drains multiple windows without idle timer gaps',async()=>{
 const f=fixture(40),started=Date.now();const timer=startResourceCheckRunner(f.pool,{policy:immediate,inspect:async()=>success(),tickIntervalMs:10000,controlIntervalMs:1});
 try{for(let i=0;i<100&&f.job.completed<40;i++)await sleep(2);assert.equal(f.job.completed,40);assert(Date.now()-started<1000);assert.equal(f.writes(),2);}finally{timer.stop();}
});
test('shared limiter caps overlap, preserves spacing, and serial searches wait for scan requests',async()=>{
 let clock=1000,active=0,peak=0;const starts=[],releases=[];
 const policy=new AdaptiveSearchPolicy({now:()=>clock,random:()=>0,sleep:async ms=>{clock+=ms;}});
 const operation=async()=>{starts.push(clock);active++;peak=Math.max(peak,active);await new Promise(resolve=>releases.push(resolve));active--;};
 const requests=[policy.runConcurrent(operation),policy.runConcurrent(operation),policy.runConcurrent(operation)];
 while(releases.length<2)await sleep(1);assert.equal(peak,2);assert(starts[1]-starts[0]>=1000);
 const serial=policy.run(async()=>{assert.equal(active,0);});
 releases[0]();while(releases.length<3)await sleep(1);releases[1]();releases[2]();await Promise.all([...requests,serial]);assert.equal(peak,2);
});
test('rejections restrict concurrency and an already in-flight success cannot clear cooldown',async()=>{
 let clock=1000;const policy=new AdaptiveSearchPolicy({now:()=>clock,random:()=>0,sleep:async ms=>{clock+=ms;}});
 await policy.record(false);await policy.record(false);await policy.record(false);const until=policy.state.cooldownUntil;
 await policy.record(true);assert.equal(policy.state.cooldownUntil,until);
 let active=0,peak=0;await Promise.all([1,2].map(()=>policy.runConcurrent(async()=>{active++;peak=Math.max(peak,active);await sleep(1);active--;})));assert.equal(peak,1);assert(clock>=until);
});
test('ETA reflects measured sub-two-second throughput',()=>{
 const f=fixture(20);assert.equal(publicResourceCheck({...f.job,completed:10,elapsed_seconds:12}).estimated_seconds,12);
});
test('non-JSON HTTP rejection still triggers the shared limiter downgrade',async()=>{
 await assert.rejects(inspectVideo('BV0000000000',{fetchImpl:async()=>({ok:false,status:412,json:async()=>{throw Error('HTML captcha');}})}),error=>error.searchRejected===true);
});
