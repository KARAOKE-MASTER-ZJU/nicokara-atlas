import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createKtvBatch,readKtvBatch,publicKtvBatch,runKtvBatchStep,KTV_BATCH_CONCURRENCY} from './ktv-batches.mjs';
import {createApi} from '../http/api.mjs';
const id='11111111-1111-4111-8111-111111111111',uuid='22222222-2222-4222-8222-222222222222';
const item={roomId:'room',uuid,requestId:id,song:{id,title:'Song',addedBy:'User',url:'https://www.bilibili.com/video/BV1GyKm6gE5M/'}};
test('batch validation rejects malformed items before database or upstream work',async()=>{
 const pool={connect(){throw Error('Unexpected database access');}};
 for(const input of [null,{id,items:[]},{id:'wrong',items:[item]},{id,items:Array(1001).fill(item)},{id,items:[item,item]},{id,items:[{...item,song:{...item.song,url:'https://example.com/'}}]},{id,items:[{...item,song:{...item.song,addedBy:''}}]}])await assert.rejects(createKtvBatch(pool,input),{status:400});
 await assert.rejects(readKtvBatch(pool,'invalid'),{status:400});
});
test('batch public progress contains outcomes, without upstream inputs',()=>{
 const output=publicKtvBatch({id,status:'running',items:[item],completed:0,succeeded:0,failed:0,results:[]});
 assert.deepEqual(output,{id,status:'running',total:1,completed:0,succeeded:0,failed:0,results:[]});
 assert.equal(JSON.stringify(output).includes('addedBy'),false);
});
test('batch API validates IDs and rejects cross-site submission before querying',async()=>{
 const api=createApi({query(){throw Error('Unexpected query');},connect(){throw Error('Unexpected connection');}});
 const send=origin=>api(new Request('https://atlas.test/api/ktv/batches',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({id,items:[]})}));
 assert.equal((await send('https://evil.test')).status,403);
 assert.equal((await send('https://atlas.test')).status,400);
 assert.equal((await api(new Request('https://atlas.test/api/ktv/batches?id=invalid'))).status,400);
});

function queueFixture(count=7){
 const row={id,status:'queued',items:Array.from({length:count},(_,index)=>({...item,requestId:randomUUID(),song:{...item.song,id:randomUUID(),title:'Song '+index}})),completed:0,succeeded:0,failed:0,attempts:0,item_attempts:{},results:[]};
 let locked=false,failCheckpoint=false;
 const query=async(sql,args=[])=>{
  if(sql.includes('pg_try_advisory_lock')){const acquired=!locked;locked=true;return {rows:[{locked:acquired}]};}
  if(sql.includes('pg_advisory_unlock')){locked=false;return {rows:[]};}
  if(sql.startsWith('SELECT * FROM ktv_batches'))return {rows:row.status==='completed'?[]:[structuredClone(row)]};
  if(sql.startsWith('UPDATE ktv_batches SET completed')){
   if(failCheckpoint){failCheckpoint=false;throw Error('Checkpoint unavailable');}
   row.completed+=args[1];row.succeeded+=args[2];row.failed+=args[3];row.results.push(...JSON.parse(args[4]));row.attempts=0;
   row.status=row.completed===row.items.length?'completed':'running';
  }else if(sql.includes('item_attempts=$2')){row.status='running';row.attempts=0;row.item_attempts=JSON.parse(args[1]);}
  else if(sql.includes("SET status='completed'"))row.status='completed';
  else throw Error('Unexpected queue query: '+sql);
  return {rows:[]};
 };
 return {row,pool:{connect:async()=>({query,release(){}})},isLocked:()=>locked,failNextCheckpoint:()=>{failCheckpoint=true;}};
}
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));

test('batch runs three requests together, checkpoints out of order, and never replays completed indices',async()=>{
 const fixture=queueFixture(),gates=fixture.row.items.map(deferred),calls=[];
 let active=0,peak=0;
 const ktv={add:async input=>{
  const index=fixture.row.items.findIndex(item=>item.song.id===input.song.id);
  calls.push(index);active++;peak=Math.max(peak,active);await gates[index].promise;active--;return {success:true};
 }};
 const first=runKtvBatchStep(fixture.pool,{ktv});await nextTurn();
 assert.deepEqual(calls,[0,1,2]);assert.equal(peak,KTV_BATCH_CONCURRENCY);
 gates[2].resolve();await nextTurn();assert.equal(fixture.row.completed,1);assert.equal(fixture.row.results[0].index,2);
 await runKtvBatchStep(fixture.pool,{ktv});assert.equal(calls.length,3,'another worker cannot acquire the lock');
 gates[1].resolve();gates[0].resolve();await first;
 for(const gate of gates)gate.resolve();
 await runKtvBatchStep(fixture.pool,{ktv});await runKtvBatchStep(fixture.pool,{ktv});
 assert.deepEqual(calls,[0,1,2,3,4,5,6]);assert.equal(fixture.row.succeeded,7);assert.equal(fixture.row.status,'completed');
 assert.deepEqual(publicKtvBatch(fixture.row).results.map(result=>result.index),[0,1,2,3,4,5,6]);
});

test('uncertain retries keep each song and request ID and count attempts independently',async()=>{
 const fixture=queueFixture(),calls=[];
 const ktv={add:async input=>{
  calls.push(structuredClone(input));
  if(input.song.id===fixture.row.items[0].song.id)throw Object.assign(Error('Lost response'),{code:'KTV_UNCERTAIN'});
  if(input.song.id===fixture.row.items[4].song.id)throw Object.assign(Error('Invalid'),{code:'KTV_RESOURCE_INVALID'});
  return {success:true};
 }};
 for(let step=0;step<3;step++)await runKtvBatchStep(fixture.pool,{ktv});
 assert.equal(fixture.row.status,'completed');assert.equal(fixture.row.succeeded,5);assert.equal(fixture.row.failed,2);
 const retries=calls.filter(input=>input.song.id===fixture.row.items[0].song.id);
 assert.equal(retries.length,3);assert(retries.every(input=>input.requestId===retries[0].requestId));
 assert.equal(calls.filter(input=>input.song.id===fixture.row.items[4].song.id).length,1);
 assert.equal(fixture.row.item_attempts[6],1,'new songs must not inherit earlier retry counts');
});

test('checkpoint failure waits for every in-flight request and restart skips saved successes',async()=>{
 const fixture=queueFixture(3),gate=deferred(),calls=[];
 fixture.failNextCheckpoint();
 const ktv={add:async input=>{
  calls.push(input);
  if(input.song.id===fixture.row.items[1].song.id)await gate.promise;
  return {success:true};
 }};
 const first=runKtvBatchStep(fixture.pool,{ktv});const rejected=assert.rejects(first,/Checkpoint unavailable/);
 await nextTurn();assert.equal(fixture.isLocked(),true);
 gate.resolve();await rejected;assert.equal(fixture.isLocked(),false);
 assert.equal(fixture.row.completed,2);
 await runKtvBatchStep(fixture.pool,{ktv});
 assert.equal(calls.length,4);assert.deepEqual(calls[3],calls[0]);assert.equal(fixture.row.succeeded,3);
});

test('room replacement stops unstarted songs while preserving concurrent successes',async()=>{
 const fixture=queueFixture(),calls=[];
 const ktv={add:async input=>{
  calls.push(input);
  if(input.song.id===fixture.row.items[0].song.id)throw Object.assign(Error('Room replaced'),{code:'KTV_ROOM_CHANGED'});
  return {success:true};
 }};
 await runKtvBatchStep(fixture.pool,{ktv});
 assert.equal(calls.length,3);assert.equal(fixture.row.succeeded,2);assert.equal(fixture.row.failed,5);assert.equal(fixture.row.status,'completed');
 const resumed=queueFixture(4);resumed.row.results=[{index:0,success:false,code:'KTV_ROOM_CHANGED'}];resumed.row.completed=1;resumed.row.failed=1;
 await runKtvBatchStep(resumed.pool,{ktv:{add(){throw Error('Must not resume a replaced room');}}});
 assert.equal(resumed.row.failed,4);assert.equal(resumed.row.status,'completed');
});

test('legacy sequential progress and retry counts survive the upgrade',async()=>{
 const fixture=queueFixture(4),calls=[];
 fixture.row.completed=2;fixture.row.succeeded=2;fixture.row.results=[0,1].map(index=>({index,success:true,songId:fixture.row.items[index].song.id}));fixture.row.attempts=2;
 const ktv={add:async input=>{calls.push(input);throw Object.assign(Error('Lost response'),{code:'KTV_UNCERTAIN'});}};
 await runKtvBatchStep(fixture.pool,{ktv});
 assert.deepEqual(calls,fixture.row.items.slice(2));assert.equal(fixture.row.item_attempts[2],3);assert.equal(fixture.row.item_attempts[3],1);
 assert.equal(fixture.row.completed,3);assert.equal(fixture.row.results.at(-1).index,2);
});
