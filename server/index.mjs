import {taskSubmissionSchema} from './tasks/task-submission.mjs';
import {resourceCheckSchema,startResourceCheckRunner} from './resources/resource-check.mjs';
import {resourcePreferenceSchema} from './accounts/resource-preferences.mjs';
import {favoriteCollectionSchema} from './accounts/favorite-collections.mjs';
import {scheduleSchema,seedMetadataSchedules} from './schedules/schedules.mjs';
import {historySchema,startHistoryRetention} from './library/history.mjs';
import http from 'node:http';
import {readRequestBody} from './http/request-body.mjs';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import worker from '../worker/index.js';
import {createPool} from './db/database.mjs';
import {createApi,json} from './http/api.mjs';
import {resourceJobSchema,startResourceJobRunner} from './resources/resource-jobs.mjs';
import {importJobSchema} from './resources/import-jobs.mjs';
import {auditSchema} from './accounts/audit.mjs';
import {initializeSearchRuntime} from './resources/search-runtime.mjs';
import {vocalJobSchema} from './vocal/vocal-jobs.mjs';
import {ktvBatchSchema,startKtvBatchRunner} from './ktv/ktv-batches.mjs';
const pool=createPool();
const api=createApi(pool,{allowPublicEdit:process.env.ALLOW_PUBLIC_EDIT==='true',readOnly:process.env.READ_ONLY==='true',allowedOrigins:(process.env.ALLOWED_ORIGINS||'http://127.0.0.1:8787,http://localhost:8787').split(',').filter(Boolean)});
const cache=new Map();
globalThis.caches={default:{
  async match(request){const entry=cache.get(request.url);return entry && entry.expires>Date.now()?entry.response.clone():undefined;},
  async put(request,response){
    if(cache.size>=100) cache.delete(cache.keys().next().value);
    const seconds=Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control')||'')?.[1]||600);
    cache.set(request.url,{response:new Response(await response.arrayBuffer(),response),expires:Date.now()+seconds*1000});
  }
}};
const root=fileURLToPath(new URL('../dist/',import.meta.url));
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
const assets={async fetch(request){
  if(!['GET','HEAD'].includes(request.method)) return json({message:'Method not allowed'},405);
  const pathname=decodeURIComponent(new URL(request.url).pathname);
  let target=path.resolve(root,'.'+pathname);
  const relative=path.relative(root,target);
  if(relative.startsWith('..')||path.isAbsolute(relative)) return json({message:'Forbidden'},403);
  try{
    if((await stat(target)).isDirectory())target=path.join(target,'index.html');
    return new Response(request.method==='HEAD'?null:await readFile(target),{headers:{'Content-Type':types[path.extname(target)]||'application/octet-stream','Cache-Control':'no-store'}});
  }catch{return json({message:'Not found'},404);}
}};
const server=http.createServer(async(incoming,outgoing)=>{
  try{
    const requestBody=await readRequestBody(incoming);
    const protocol=incoming.headers['x-forwarded-proto']==='https'?'https':'http';
    const host=incoming.headers.host||'127.0.0.1';
    const controller=new AbortController();
    outgoing.on('close',()=>{if(!outgoing.writableEnded)controller.abort();});
    const request=new Request(new URL(incoming.url,`${protocol}://${host}`),{signal:controller.signal,method:incoming.method,headers:incoming.headers,...(!['GET','HEAD'].includes(incoming.method)?{body:requestBody}:{})});
    const response=await api(request)||await worker.fetch(request,{ASSETS:assets,SEARCH_MODE:'primary-first'},{waitUntil(promise){promise.catch(error=>console.error('Cache error:',error.message));}});
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  }catch(error){console.error('Request error:',error.code||error.name);const response=json({message:error.status?error.message:'服务器暂时无法处理请求',code:error.code},error.status||500);outgoing.writeHead(response.status,Object.fromEntries(response.headers));outgoing.end(await response.text());}
});
server.requestTimeout=30000;
server.headersTimeout=15000;
await pool.query('SELECT 1');
await pool.query(taskSubmissionSchema);
await pool.query(resourceJobSchema);
await pool.query(importJobSchema);
await pool.query(auditSchema);
await pool.query(vocalJobSchema);
await pool.query(ktvBatchSchema);
await pool.query(resourceCheckSchema);
await pool.query(resourcePreferenceSchema);
await pool.query(favoriteCollectionSchema);
await pool.query(scheduleSchema);
await seedMetadataSchedules(pool);
await initializeSearchRuntime(pool);
await pool.query(historySchema);
startHistoryRetention(pool);
startResourceJobRunner(pool);
startResourceCheckRunner(pool);
startKtvBatchRunner(pool);
server.listen(Number(process.env.PORT||8788),'127.0.0.1',()=>console.log('NICOKARA ECS API ready'));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{server.close(()=>{pool.end().finally(()=>process.exit(0));});setTimeout(()=>process.exit(1),10000).unref();});
