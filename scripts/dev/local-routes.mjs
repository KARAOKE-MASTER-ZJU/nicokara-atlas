import {gzipSync} from 'node:zlib';
import worker from '../../worker/index.js';
import {readRequestBody} from '../../server/http/request-body.mjs';
import {proxyLocalApi} from './local-api-proxy.mjs';
import {publicRuntimeConfigPath,runtimeConfig} from './runtime-config.ts';

const searchRoutes=new Set(['/api/bilibili-search','/api/bilibili-collection','/api/bilibili-source']);
const noStore={'Cache-Control':'no-store'};
const allowedHosts=new Set(['127.0.0.1','localhost','[::1]']);

function installLocalCache(){
  const entries=new Map();
  globalThis.caches={default:{
    async match(request){
      const entry=entries.get(request.url);
      if(!entry||entry.expires<=Date.now()){entries.delete(request.url);return;}
      return entry.response.clone();
    },
    async put(request,response){
      const seconds=Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control')||'')?.[1]||600);
      for(const [key,entry] of entries)if(entry.expires<=Date.now())entries.delete(key);
      if(entries.size>=100)entries.delete(entries.keys().next().value);
      entries.set(request.url,{response:new Response(await response.arrayBuffer(),response),expires:Date.now()+seconds*1000});
    },
  }};
}

export function localRoutes({upstream, serving}){
  const runtime=runtimeConfig(upstream?'ecs':'isolated');
  installLocalCache();

  return async function route(incoming){
    const url=new URL(incoming.url,'http://'+(incoming.headers.host||'127.0.0.1'));
    if(!allowedHosts.has(url.hostname))return new Response('Invalid host',{status:403});
    if(url.pathname===publicRuntimeConfigPath){
      if(!['GET','HEAD'].includes(incoming.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD',...noStore}});
      return Response.json(runtime,{headers:noStore});
    }
    if(url.pathname==='/api/health')return Response.json({
      service:'nicokara-atlas',success:true,frontend:'vue',serving,localMode:upstream?'proxy':'isolated',apiOrigin:upstream,
    },{headers:noStore});
    if(!url.pathname.startsWith('/api/'))return;
    const headers=new Headers(incoming.headers),raw=await readRequestBody(incoming);
    headers.delete('content-encoding');
    headers.delete('content-length');
    // Large library writes must fit the upstream gateway's request limit.
    const body=raw.length>1024*1024?gzipSync(raw):raw;
    if(body!==raw)headers.set('Content-Encoding','gzip');
    const request=new Request(url,{method:incoming.method,headers,...(!['GET','HEAD'].includes(incoming.method)?{body}:{})});
    if(!upstream&&searchRoutes.has(url.pathname)&&['GET','OPTIONS'].includes(incoming.method)){
      const assets={fetch:()=>new Response('Not found',{status:404})};
      return worker.fetch(request,{ASSETS:assets},{waitUntil(promise){promise.catch(console.error);}});
    }
    return proxyLocalApi(request,{upstream});
  };
}

export async function sendLocalResponse(response,outgoing,head=false){
  const headers=Object.fromEntries(response.headers),cookies=response.headers.getSetCookie();
  if(cookies.length)headers['set-cookie']=cookies;
  const body=head?undefined:Buffer.from(await response.arrayBuffer());
  outgoing.writeHead(response.status,headers);
  outgoing.end(body);
}

export function localRouteError(error){
  console.error(error.code||error.name);
  return Response.json({
    message:error.status?error.message:'本地代理暂时无法连接服务器',code:error.code,
  },{status:error.status||502,headers:noStore});
}
