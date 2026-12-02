import '../../tests/helpers/test-database-env.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import { createPool } from '../../apps/server/dist/infra/db/database.js';
import {AdaptiveSearchPolicy} from '@atlas/bilibili';
import { resourceCheckSchema } from '../../apps/server/dist/modules/resources/checks/repository.js';
import { createResourceCheck } from '../../apps/server/dist/modules/resources/checks/service.js';
import { startResourceCheckRunner } from '../../apps/server/dist/modules/resources/checks/runner.js';
import { checkIdentity } from '../../apps/server/dist/modules/resources/checks/selection.js';
import { inspectVideo } from '../../apps/server/dist/modules/resources/checks/lookup.js';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
// Supply the deployed comparison module from the original checkout.
const baseline=process.env.SCAN_BENCHMARK_BASELINE;
if(!baseline)throw Error('Set SCAN_BENCHMARK_BASELINE to the historical resource check module');
const legacy=await import(pathToFileURL(resolve(baseline)).href);
// Upload to an isolated test checkout, where resource-check-legacy.mjs is the
// deployed baseline. Online library access is GET only; all writes use TEMP tables.
const candidate={resourceCheckSchema,createResourceCheck,startResourceCheckRunner,checkIdentity,inspectVideo};
const pool=createPool(),client=await pool.connect();
const sampleCount=Number(process.env.SCAN_BENCHMARK_SAMPLE||20),report=[];
let phase=null;
const query=async(sql,args=[])=>{
 const started=performance.now();try{return await client.query(sql,args);}finally{
  if(phase){phase.sqlMs+=performance.now()-started;phase.sqlCalls++;
   if(sql.startsWith('UPDATE library_state')){phase.libraryWrites++;phase.libraryPayloadBytes+=Buffer.byteLength(JSON.stringify(args[0]));}
  }
 }
};
const temporary={query,connect:async()=>({query,release(){}})};
try{
 const state=await (await fetch(process.env.SCAN_LIBRARY_URL||'http://127.0.0.1:8788/api/library')).json();
 const data=state.data,groups=new Map();
 for(const video of data.videos){const id=candidate.checkIdentity(video.url);if(id){const ids=groups.get(id.key)||[];ids.push(video.id);groups.set(id.key,ids);}}
 const keys=[...groups.keys()].sort(),selected=Array.from({length:Math.min(sampleCount,keys.length)},(_,i)=>keys[Math.floor(i*keys.length/sampleCount)]);
 const ids=selected.flatMap(key=>groups.get(key));
 await query(`CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text);
 CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb,saved_at timestamptz NOT NULL DEFAULT now());
 CREATE TEMP TABLE account_activity(id uuid PRIMARY KEY,actor_id text,actor_name text,actor_kind text,action text,details jsonb)`);
 await query(candidate.resourceCheckSchema.replace('CREATE TABLE IF NOT EXISTS','CREATE TEMP TABLE'));
 await query("INSERT INTO library_state VALUES('main',$1,'benchmark')",[JSON.stringify(data)]);
 const baselineSnapshot=JSON.stringify(data);
 for(const config of [
  {name:'baseline',module:legacy,concurrency:1,batchSize:1},
  {name:'continuous',module:candidate,concurrency:1,batchSize:1},
  {name:'batched',module:candidate,concurrency:1,batchSize:20},
  {name:'concurrent-2',module:candidate,concurrency:2,batchSize:20}
 ]){
  phase=null;await query('TRUNCATE resource_check_jobs,library_history,account_activity');
  await query("UPDATE library_state SET data=$1,version='benchmark' WHERE id='main'",[baselineSnapshot]);
  const job=await config.module.createResourceCheck(temporary,ids,{id:'benchmark',username:'isolated benchmark'});
  phase={name:config.name,groups:job.groups,resources:job.total,requests:0,rejections:0,errors:0,peakConcurrency:0,requestMs:[],libraryWrites:0,libraryPayloadBytes:0,sqlCalls:0,sqlMs:0};
  const policy=new AdaptiveSearchPolicy();let active=0;
  const inspect=async(key,options)=>{
   active++;phase.requests++;phase.peakConcurrency=Math.max(phase.peakConcurrency,active);const started=performance.now();
   try{return await config.module.inspectVideo(key,options);}catch(error){phase.errors++;if(error.searchRejected)phase.rejections++;throw error;}
   finally{phase.requestMs.push(performance.now()-started);active--;}
  };
  const started=performance.now(),timer=config.module.startResourceCheckRunner(temporary,{inspect,policy,concurrency:config.concurrency,batchSize:config.batchSize,controlIntervalMs:250});
  let row;
  try{
   while(performance.now()-started<300000){
    row=(await query('SELECT status,completed,checked,unavailable,failed FROM resource_check_jobs WHERE id=$1',[job.id])).rows[0];
    if(row.status==='completed')break;
    if(phase.rejections){await query("UPDATE resource_check_jobs SET status='cancelled' WHERE id=$1",[job.id]);break;}
    await new Promise(resolve=>setTimeout(resolve,100));
   }
  }finally{timer.stop?.();clearInterval(timer);while(active)await new Promise(resolve=>setTimeout(resolve,100));await new Promise(resolve=>setTimeout(resolve,300));}
  phase.elapsedSeconds=(performance.now()-started)/1000;phase.result=row;
  phase.meanRequestMs=phase.requestMs.reduce((a,b)=>a+b,0)/Math.max(1,phase.requestMs.length);delete phase.requestMs;
  report.push({...phase});console.log(JSON.stringify(phase));
  const denied=phase.rejections;phase=null;await writeFile('scan-benchmark-report.json',JSON.stringify({sample:selected.length,libraryMiB:Buffer.byteLength(baselineSnapshot)/1024/1024,report},null,2));
  if(denied||row.status!=='completed')break;
  await new Promise(resolve=>setTimeout(resolve,3000));
 }
 if(process.env.SCAN_SYNTHETIC_TEST==='1')console.log(await readFile('scan-benchmark-report.json','utf8'));
}finally{phase=null;client.release();await pool.end();}
