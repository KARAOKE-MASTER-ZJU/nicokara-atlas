import {mkdir, readFile, appendFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {atomicJson} from './http.mjs';
import {key} from '#atlas-server/metadata/model.mjs';

export const API='https://api.fujiwarahaji.me/v4/';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export class FujiClient {
  constructor(out,{delay=1000,offline=false,ttl=7*86400000}={}) {
    if(!Number.isFinite(delay)||delay<0)throw new Error('Invalid delay');
    if(!Number.isFinite(ttl)||ttl<0)throw new Error('Invalid cache TTL');
    this.out=out;this.delay=delay;this.offline=offline;this.ttl=ttl;
    this.memo=new Map();this.inflight=new Map();this.last=0;this.blocked=false;
    this.stats={calls:{list:0,tax:0,music:0},cacheHits:{list:0,tax:0,music:0},deduplicated:0};
  }
  valid(data,kind,id) {
    if(kind==='list')return Array.isArray(data)&&data.every(x=>x.name&&(id==='music'?x.song_id!=null:x.tax_id!=null));
    return data?.type===kind.replace('tax','disc')&&String(data[kind==='tax'?'tax_id':'song_id'])===String(id)&&(kind!=='tax'||Array.isArray(data.song??data.music));
  }
  async cached(kind,id) {
    const query=kind==='list'?`list?type=${id}`:`${kind}?id=${id}`,url=API+query;
    const paths=[join(this.out,'raw',`${kind}-${id}.json`),resolve('outputs/song-metadata/cache',key(url)+'.json')];
    if(kind==='tax')paths.push(resolve(`outputs/idolmaster-full/disc-${id}.json`));
    // Legacy music-* files are projections. Only the original HTTP cache qualifies as raw.
    for(const path of paths){
      let c;try{c=JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)continue;throw e;}
      if(c.url===url&&this.valid(c.data,kind,id)&&Number.isFinite(c.time)&&Date.now()-c.time<this.ttl){
        this.stats.cacheHits[kind]++;
        if(path!==paths[0])await atomicJson(paths[0],c);
        return c;
      }
    }
    return null;
  }
  async get(kind,id,{cacheOnly=false}={}) {
    const token=`${kind}-${id}-${cacheOnly}`;
    if(this.inflight.has(token)){this.stats.deduplicated++;return this.inflight.get(token);}
    const task=this.request(kind,id,{cacheOnly});this.inflight.set(token,task);
    try{return await task;}finally{this.inflight.delete(token);}
  }
  async request(kind,id,{cacheOnly=false}={}) {
    if(!['list','tax','music'].includes(kind)||(kind==='list'&&!['disc','music'].includes(id))||(kind!=='list'&&!/^\d+$/.test(String(id))))throw new Error('Undocumented request');
    const k=`${kind}-${id}`;
    if(this.memo.has(k)){this.stats.deduplicated++;return this.memo.get(k);}
    await mkdir(join(this.out,'raw'),{recursive:true});
    const cached=await this.cached(kind,id);
    if(cached){this.memo.set(k,cached);return cached;}
    if(cacheOnly||this.offline)return null;
    if(this.blocked)throw new Error('Access stopped after challenge/403');
    const url=API+(kind==='list'?`list?type=${id}`:`${kind}?id=${id}`);
    for(let attempt=0;attempt<3;attempt++){
      await sleep(Math.max(0,this.last+this.delay-Date.now()));this.last=Date.now();
      this.stats.calls[kind]++;
      let status=null;
      try{
        const r=await fetch(url,{headers:{'User-Agent':'NicokaraAtlasMetadata/1.0 (metadata only)',Accept:'*/*'},redirect:'error',signal:AbortSignal.timeout(30000)});
        status=r.status;const body=await r.text();
        await appendFile(join(this.out,'http-events.jsonl'),JSON.stringify({url,status,attempt,at:new Date().toISOString()})+'\n');
        if(status===403||/captcha|cf-chl-|verify you are human|验证码/i.test(body)){
          await atomicJson(join(this.out,'raw',`${k}-challenge.json`),{url,status,headers:Object.fromEntries(r.headers),body});
          this.blocked=true;await atomicJson(join(this.out,'STOP.json'),{url,status,reason:'challenge_or_403',at:new Date().toISOString()});
          throw Object.assign(new Error('challenge_or_403'),{terminal:true,status});
        }
        if(status===429||status>=500){
          const h=r.headers.get('retry-after');const wait=h?(/^\d+(\.\d+)?$/.test(h)?Number(h)*1000:Date.parse(h)-Date.now()):1000*2**attempt;
          if(attempt<2){await sleep(Math.max(0,Number.isFinite(wait)?wait:1000));continue;}
        }
        if(!r.ok){await atomicJson(join(this.out,'raw',`${k}-error.json`),{url,status,headers:Object.fromEntries(r.headers),body});throw Object.assign(new Error(`HTTP ${status}`),{terminal:true,status});}
        let data;try{data=JSON.parse(body);}catch{await atomicJson(join(this.out,'raw',`${k}-invalid.json`),{url,status,headers:Object.fromEntries(r.headers),body});throw Object.assign(new Error('Invalid/empty JSON'),{terminal:body.trim()==='',status});}
        if(!this.valid(data,kind,id))throw Object.assign(new Error('Invalid response identity/schema'),{terminal:true});
        const c={url,time:Date.now(),collectedAt:new Date().toISOString(),status,headers:Object.fromEntries(r.headers),data};
        await atomicJson(join(this.out,'raw',`${k}.json`),c);this.memo.set(k,c);return c;
      }catch(e){
        await appendFile(join(this.out,'http-events.jsonl'),JSON.stringify({url,status,attempt,error:e.message,at:new Date().toISOString()})+'\n');
        if(e.terminal||attempt===2)throw e;
        await sleep(1000*2**attempt);
      }
    }
  }
}
