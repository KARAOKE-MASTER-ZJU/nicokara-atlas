import '../scripts/test-database-env.mjs';
// Session-local temporary tables shadow production tables; no production rows are changed.
import assert from 'node:assert/strict';
import {createPool} from './database.mjs';
const {resourceCheckSchema,createResourceCheck,finishResourceCheck,cancelResourceCheck,startResourceCheckRunner}=await import(process.env.RESOURCE_CHECK_TEST_MODULE||'./resource-check.mjs');
const pool=createPool(),client=await pool.connect(),query=client.query.bind(client),temporary={query,connect:async()=>({query,release(){}})};
const url='https://www.bilibili.com/video/BV1fpv6BaEHD/';
const fixture={tags:[],tracks:[{id:'t',title:'Test',aliases:[],tagIds:[]}],versions:[{id:'v',trackId:'t',displayName:'',tagIds:[]}],videos:[{id:'a',songVersionId:'v',title:'P1',url,tagIds:[],priority:5},{id:'b',songVersionId:'v',title:'P2',url:url+'?p=2',tagIds:[],priority:9}]};
try{
 await query('CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text);CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb);CREATE TEMP TABLE account_activity(id uuid PRIMARY KEY,actor_id text,actor_name text,actor_kind text,action text,details jsonb)');
 await query(resourceCheckSchema.replace('CREATE TABLE IF NOT EXISTS','CREATE TEMP TABLE'));
 await query('INSERT INTO library_state VALUES($1,$2,$3)',['main',JSON.stringify(fixture),'baseline']);
 const job=await createResourceCheck(temporary,['a','b'],{id:'test',username:'Test'});
 assert.equal(job.groups,1);assert.equal(job.total,2);
 assert.equal((await createResourceCheck(temporary,['a'],null)).id,job.id);
 let raw=(await query('SELECT * FROM resource_check_jobs WHERE id=$1',[job.id])).rows[0];
 await query("UPDATE resource_check_jobs SET status='running' WHERE id=$1",[job.id]);
 await finishResourceCheck(temporary,raw,raw.items[0],{available:true,pages:[{page:1,cid:'22'}],weighted:{videoWeight:88,weightMetadata:{favorites:123}}});
 let library=(await query("SELECT data FROM library_state WHERE id='main'")).rows[0].data;
 assert.equal(library.videos[0].priority,88);assert(library.videos[1].tagIds.includes('resource-unavailable'));
 assert.equal((await query('SELECT status FROM resource_check_jobs WHERE id=$1',[job.id])).rows[0].status,'completed');
 assert.equal((await query('SELECT count(*)::int AS n FROM account_activity')).rows[0].n,2);
 const recovery=await createResourceCheck(temporary,['a','b'],null);
 raw=(await query('SELECT * FROM resource_check_jobs WHERE id=$1',[recovery.id])).rows[0];
 // Run the actual worker against temporary tables and an injected successful upstream.
 const timer=startResourceCheckRunner(temporary,{tickIntervalMs:10,policy:{run:fn=>fn()},inspect:async()=>({available:true,pages:[{page:1,cid:'22'},{page:2,cid:'33'}],weighted:{videoWeight:99,weightMetadata:{favorites:200}}})});
 try{for(let i=0;i<100;i++){await new Promise(r=>setTimeout(r,20));if((await query('SELECT status FROM resource_check_jobs WHERE id=$1',[recovery.id])).rows[0].status==='completed')break;}}finally{clearInterval(timer);}
 assert.equal((await query('SELECT status FROM resource_check_jobs WHERE id=$1',[recovery.id])).rows[0].status,'completed');
 library=(await query("SELECT data FROM library_state WHERE id='main'")).rows[0].data;
 assert(library.videos.every(v=>v.available&&!v.tagIds.includes('resource-unavailable')));
 const cancelled=await createResourceCheck(temporary,['a'],null);
 raw=(await query('SELECT * FROM resource_check_jobs WHERE id=$1',[cancelled.id])).rows[0];
 await cancelResourceCheck(temporary,cancelled.id);
 await finishResourceCheck(temporary,raw,raw.items[0],{available:false,reason:'Missing'});
 assert.deepEqual((await query("SELECT data FROM library_state WHERE id='main'")).rows[0].data,library);
 const failed=await createResourceCheck(temporary,['a'],null);
 raw=(await query('SELECT * FROM resource_check_jobs WHERE id=$1',[failed.id])).rows[0];
 await query("UPDATE resource_check_jobs SET status='running' WHERE id=$1",[failed.id]);
 await finishResourceCheck(temporary,raw,raw.items[0],{error:'timeout'});
 assert.deepEqual((await query("SELECT data FROM library_state WHERE id='main'")).rows[0].data,library);
 console.log('PostgreSQL temporary tables: submission, grouping, deduplication, runner, score refresh, unavailable label, recovery, audit, cancellation and failure isolation passed');
}finally{client.release();await pool.end();}
