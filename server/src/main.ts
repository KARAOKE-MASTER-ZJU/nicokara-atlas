import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {initializeRuntime} from '../runtime.mjs';
import {checkDatabase,createPool} from './db/database.js';
import {fetchBilibili} from './domains/resources/search-runtime.js';
import {createApi} from './http/api.js';
import {readRequestBody} from './http/request-body.js';
import {json,requestError} from './http/response.js';

const pool=createPool();
const api=createApi(pool,{readOnly:process.env.READ_ONLY==='true',allowedOrigins:(process.env.ALLOWED_ORIGINS||'http://127.0.0.1:8787,http://localhost:8787').split(',').filter(Boolean)});
const root=fileURLToPath(new URL('../../dist/',import.meta.url));
const types: Record<string, string>={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
async function fetchAsset(request: Request){
  if(!['GET','HEAD'].includes(request.method)) return json({message:'Method not allowed'},405);
  const pathname=decodeURIComponent(new URL(request.url).pathname);
  let target=path.resolve(root,'.'+pathname);
  const relative=path.relative(root,target);
  if(relative.startsWith('..')||path.isAbsolute(relative)) return json({message:'Forbidden'},403);
  try{
    if((await stat(target)).isDirectory())target=path.join(target,'index.html');
    return new Response(request.method==='HEAD'?null:await readFile(target),{headers:{'Content-Type':types[path.extname(target)]||'application/octet-stream','Cache-Control':'no-store'}});
  }catch{return json({message:'Not found'},404);}
}
const server=http.createServer(async(incoming,outgoing)=>{
  try{
    const requestBody=await readRequestBody(incoming);
    const protocol=incoming.headers['x-forwarded-proto']==='https'?'https':'http';
    const host=incoming.headers.host||'127.0.0.1';
    const controller=new AbortController();
    outgoing.on('close',()=>{if(!outgoing.writableEnded)controller.abort();});
    const request=new Request(new URL(incoming.url!,`${protocol}://${host}`),{signal:controller.signal,method:incoming.method,headers:incoming.headers as RequestInit['headers'],...(!['GET','HEAD'].includes(incoming.method!)?{body:requestBody}:{})});
    const response=await api(request)||await fetchBilibili(request,{waitUntil(promise){promise.catch(error=>console.error('Cache error:',error.message));}})||await fetchAsset(request);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  }catch(error){const response=requestError(error);outgoing.writeHead(response.status,Object.fromEntries(response.headers));outgoing.end(await response.text());}
});
server.requestTimeout=30000;
server.headersTimeout=15000;
await checkDatabase(pool);
await initializeRuntime(pool);
server.listen(Number(process.env.PORT||8788),'127.0.0.1',()=>console.log('NICOKARA ECS API ready'));
for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>{server.close(()=>{pool.end().finally(()=>process.exit(0));});setTimeout(()=>process.exit(1),10000).unref();});
