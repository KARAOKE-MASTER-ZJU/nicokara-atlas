import test from 'node:test';
import assert from 'node:assert/strict';
import {createKtvBatch,readKtvBatch,publicKtvBatch} from './ktv-batches.mjs';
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
