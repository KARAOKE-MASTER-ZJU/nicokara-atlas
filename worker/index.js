export function normalizeUploaderId(value) { const text=String(value??'').trim(); return /^[1-9][0-9]*$/.test(text)?text:null; }
import {searchCandidateGate,songSearchVariants} from '../shared/rules/search-rules.mjs';
import {readCollection} from './collection.mjs';
import {readSourcePage} from './source-import.mjs';
import {calculateVideoWeight,applyVideoWeight} from './video-weight.mjs';
import {searchPolicy} from './search-policy.mjs';
import {buildVisitorCookie} from './visitor-session.mjs';
import {readSearchPage} from './search-results.mjs';
import {fetchUpstream} from './upstream.mjs';
import {planSourceImport} from '../shared/rules/new-resource-rules.mjs';
export {configureSearchPolicy} from './search-policy.mjs';
export const searchPolicyStatus=()=>searchPolicy.snapshot();
const checkpointMemory=new Map();
let searchStorage={get:async key=>checkpointMemory.get(key),put:async(key,data)=>{checkpointMemory.set(key,data);},delete:async key=>{checkpointMemory.delete(key);}};
export function configureSearchStorage(storage){searchStorage=storage;}

const API_BASE = 'https://api.bilibili.com';
const REFERER = 'https://www.bilibili.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
const SEARCH_MODIFIERS = ['纯k投屏','ニコカラ','カラオケ','ビリカラ','卡拉OK字幕'];

let sessionCache = null;
export async function waitForNextSearchPage(signal,{random=Math.random,sleep=(ms,signal)=>new Promise((resolve,reject)=>{
 signal?.throwIfAborted();
 const onAbort=()=>{clearTimeout(timer);reject(signal.reason);};
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);
 signal?.addEventListener('abort',onAbort,{once:true});
})}={}){
 const ms=500+Math.floor(random()*1001);
 await sleep(ms,signal);
 signal?.throwIfAborted();
 return ms;
}

const json = (body, status = 200, extraHeaders = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*',...extraHeaders},
});

function stripHtml(value = '') {
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function normalize(value = '') {
  return stripHtml(value).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu, '');
}

function formatDuration(value) {
  if (typeof value === 'string' && value.includes(':')) return value;
  const total = Math.max(0, Number(value) || 0), minutes = Math.floor(total / 60), seconds = Math.floor(total % 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

async function fetchJson(url, cookie = '', signal) {
  signal?.throwIfAborted();
  const response = await fetchUpstream(url, {signal,headers:{'User-Agent':USER_AGENT,Referer:REFERER,Accept:'application/json, text/plain, */*',...(cookie?{Cookie:cookie}:{})}});
  const body = await response.json().catch(() => null);
  signal?.throwIfAborted();
  const rejected=[412,429].includes(response.status)||!!(body?.data?.v_voucher||response.headers.get('x-bili-gaia-vvoucher'))||[-352,-412].includes(body?.code);
  if(rejected)throw Object.assign(new Error(body?.data?.v_voucher?'搜索接口返回验证凭据，未取得结果':`搜索请求被拒绝：HTTP ${response.status} / code ${body?.code}`),{searchRejected:true,httpStatus:response.status,apiCode:body?.code,hasVoucher:!!(body?.data?.v_voucher||response.headers.get('x-bili-gaia-vvoucher'))});
  if (!response.ok || !body) throw new Error(`Bilibili HTTP ${response.status} (${new URL(url).pathname})`);
  if (body.code !== 0) throw new Error(body.message || `Bilibili code ${body.code}`);
  if (body.data?.v_voucher) throw new Error('Bilibili 风控，请稍后重试');
  return body;
}

async function getSession(signal) {
  if (sessionCache && sessionCache.expiresAt > Date.now()) return sessionCache;
  const home = await fetchUpstream(REFERER, {signal,headers:{'User-Agent':USER_AGENT,Referer:REFERER}});
  const setCookies = typeof home.headers.getSetCookie === 'function'
    ? home.headers.getSetCookie()
    : [home.headers.get('set-cookie') || ''];
  const cookie=await buildVisitorCookie(setCookies,async existingCookie=>{
    try {
      const finger = await fetchJson(`${API_BASE}/x/frontend/finger/spi`, existingCookie, signal);
      return finger.data;
    } catch (error) {
      signal?.throwIfAborted();
      console.warn('Bilibili visitor initialization unavailable; trying search:', error.message);
      return null;
    }
  });
  const complete=/(?:^|; )buvid3=[^;]+/.test(cookie)&&/(?:^|; )buvid4=[^;]+/.test(cookie);
  sessionCache = {cookie,expiresAt:Date.now()+(complete?30*60*1000:60*1000)};
  return sessionCache;
}

async function searchPage(keyword, session, order, page, signal) {
    return searchPolicy.run(async()=>{
    const started=Date.now();
    const query = new URLSearchParams({search_type:'video',keyword,order,page:String(page),page_size:'20'});
    try{
    const body = await fetchJson(`${API_BASE}/x/web-interface/search/type?${query}`, session.cookie, signal);
    const result=readSearchPage(body.data,page);
    console.info('Search page:',JSON.stringify({keyword,page,rows:result.rows.length,elapsedMs:Date.now()-started}));
    return Object.assign(result.rows,{searchPageFinished:result.finished});
    }catch(error){console.warn('Search request:',JSON.stringify({keyword,page,httpStatus:error.httpStatus,apiCode:error.apiCode,hasVoucher:error.hasVoucher,message:error.message}));throw error;}
    },signal);
}

async function enrichCandidates(items, enrich) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({length:Math.min(4,items.length)}, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await enrich(items[index]);
    }
  }));
  return results;
}

async function searchBilibili(keyword, signal) {
  const session = await getSession(signal);
  const checkpointKey='pages-v7-attribution:'+keyword;
  const checkpoint=await searchStorage.get(checkpointKey)||{modifier:0,page:1,rows:[]};
  const found=new Map(checkpoint.rows.map(row=>[row.bvid,row]));
  const collect = async order => {
    for (let index=checkpoint.modifier;index<SEARCH_MODIFIERS.length;index++) {
      const modifier=SEARCH_MODIFIERS[index];
      for (let page=index===checkpoint.modifier?checkpoint.page:1;page<=5;page++) {
        const rows = await searchPage(`${keyword} ${modifier}`, session, order, page, signal);
        for (const row of rows) if (row?.bvid&&!found.has(row.bvid)) found.set(row.bvid,row);
        const finished=rows.searchPageFinished||page===5;
        await searchStorage.put(checkpointKey,{modifier:finished?index+1:index,page:finished?1:page+1,rows:[...found.values()]});
        if (finished) break;
      }
    }
  };
  const accepted = () => [...found.values()].filter(row => searchCandidateGate(stripHtml(row.title),stripHtml(row.tag),keyword));
  await collect('stow');
  const now=Date.now()/1000, ranked=accepted().map(row=>{
    const title=stripHtml(row.title),tag=stripHtml(row.tag);
    const play=Number(row.play)||0,favorites=Number(row.favorites)||0,videoWeight=calculateVideoWeight(play,favorites,row.pubdate,now);
    return {bvid:row.bvid,title,author:row.author||'',uploaderId:normalizeUploaderId(row.mid),duration:formatDuration(row.duration),play,favorites,pic:String(row.pic||'').replace(/^\/\//,'https://'),tag,publishedDate:Number(row.pubdate)||null,videoWeight:Number(videoWeight.toFixed(2)),matchedModifiers:SEARCH_MODIFIERS.filter(modifier=>normalize(`${title} ${tag}`).includes(normalize(modifier))),url:`https://www.bilibili.com/video/${row.bvid}/`};
  }).sort((a,b)=>b.videoWeight-a.videoWeight||b.favorites-a.favorites);
  // At most 20 extra collection detail requests per keyword; ordinary title
  // candidates keep their existing coverage. No extra search query or sort.
  let collections=0;
  const bounded=ranked.filter(item=>searchCandidateGate(item.title,item.tag,keyword)!=='collection'||++collections<=20);
  const expanded=await enrichCandidates(bounded, item=>enrichSearchCandidate(item,session.cookie,signal));
  if(expanded.every(item=>item.metadataComplete!==false))await searchStorage.delete(checkpointKey);
  // An unrelated collection must not make handleSearch stop before trying the
  // next existing spelling variant. Reuse attribution parsing for this gate.
  const relevant=expanded.filter(item=>item.metadataComplete===false||searchCandidateGate(item.title,item.tag,keyword)!=='collection'||planSourceImport([{id:'search-target',title:keyword}],item).some(entry=>entry.trackId==='search-target'));
  return relevant.map(item=>applyVideoWeight(item,now)).sort((a,b)=>b.videoWeight-a.videoWeight);
}

export async function enrichSearchCandidate(item,cookie='',signal){
 signal?.throwIfAborted();
 const key='video-metadata-v1:'+item.bvid;
 try{
  const cached=await searchStorage.get(key);
  if(cached?.expires>Date.now()&&completeVideoDirectory(cached.metadata?.parts))return {...item,...cached.metadata,metadataComplete:true};
  const view=await fetchJson(API_BASE+'/x/web-interface/view?bvid='+encodeURIComponent(item.bvid),cookie,signal);
  const pages=Array.isArray(view.data?.pages)?view.data.pages:[];
  if(!completeVideoDirectory(pages)||(Number(view.data?.videos)>0&&Number(view.data.videos)!==pages.length))throw Error('视频分P目录不完整');
  const metadata={metadataComplete:true,description:stripHtml(view.data?.desc||''),uploaderId:normalizeUploaderId(view.data?.owner?.mid)||item.uploaderId,parts:pages.map(page=>({page:Number(page.page),part:stripHtml(page.part||''),duration:formatDuration(page.duration)}))};
  if(pages.length&&pages.every(page=>Number(page.duration)>0))await searchStorage.put(key,{expires:Date.now()+1800000,metadata});
  return {...item,...metadata};
 }catch(error){
  signal?.throwIfAborted();
  return {...item,metadataComplete:false,metadataError:error.message,parts:[]};
 }
}

function completeVideoDirectory(parts){
 return Array.isArray(parts)&&parts.length>0&&parts.every((p,i)=>Number(p.page)===i+1);
}

export async function enrichVideoDuration(item, cookie = '', signal) {
  let pages = [];
  let totalDuration = item.duration || '';
  let uploaderId=normalizeUploaderId(item.uploaderId);
  try {
    const view = await fetchJson(`${API_BASE}/x/web-interface/view?bvid=${encodeURIComponent(item.bvid)}`, cookie, signal);
    pages = Array.isArray(view.data?.pages) ? view.data.pages : [];
    uploaderId=normalizeUploaderId(view.data?.owner?.mid)||uploaderId;
    if (view.data?.duration) totalDuration = formatDuration(view.data.duration);
  } catch { /* The page-list endpoint can remain available when view is blocked. */ }
  if (!pages.length || pages.some(page => !page.duration)) {
    try {
      const list = await fetchJson(`${API_BASE}/x/player/pagelist?bvid=${encodeURIComponent(item.bvid)}`, cookie, signal);
      if (Array.isArray(list.data) && list.data.length) pages = list.data;
    } catch { /* Preserve any metadata already returned by search or view. */ }
  }
  if (!pages.length || pages.some(page => !page.duration)) {
    try {
      const response = await fetchUpstream(`https://www.bilibili.com/video/${encodeURIComponent(item.bvid)}/`, {signal,headers:{'User-Agent':USER_AGENT,Referer:REFERER}});
      const html = await response.text();
      const state = html.match(/window\.__INITIAL_STATE__\s*=\s*(\{.*?\});/s);
      const video = state ? JSON.parse(state[1]).videoData : null;
      if (Array.isArray(video?.pages) && video.pages.length) pages = video.pages;
      uploaderId=normalizeUploaderId(video?.owner?.mid)||uploaderId;
      if (video?.duration) totalDuration = formatDuration(video.duration);
    } catch { /* Keep known durations when the video page is also unavailable. */ }
  }
  const original = item.parts || [];
  const parts = pages.length ? pages.map((page, index) => {
    const number = Number(page.page) || index + 1;
    const previous = original.find(part => Number(part.page) === number);
    return {page:number, part:stripHtml(page.part || previous?.part || ''), duration:page.duration ? formatDuration(page.duration) : previous?.duration || ''};
  }) : original;
  if (!totalDuration && parts.length && parts.every(part => part.duration)) {
    const seconds = parts.reduce((sum, part) => sum + String(part.duration).split(':').reduce((total, value) => total * 60 + Number(value), 0), 0);
    totalDuration = formatDuration(seconds);
  }
  return {...item, uploaderId, duration:totalDuration, parts};
}

async function handleSearch(request, context) {
  const signal=request.signal;
  const started=Date.now();
  signal.throwIfAborted();
  const url = new URL(request.url), keyword = (url.searchParams.get('keyword') || '').trim();
  if (keyword.length < 1 || keyword.length > 80) return json({success:false,message:'歌曲名称须为 1–80 个字符'},400);
  const cache = caches.default, cacheUrl = new URL(url.toString());
  cacheUrl.searchParams.set('_cache', 'search-adaptive-v7-attribution');
  cacheUrl.searchParams.delete('refresh');
  const cacheKey = new Request(cacheUrl.toString(), {method:'GET'}), cached = url.searchParams.get('refresh')==='1' ? null : await cache.match(cacheKey);
  if (cached) { const body=await cached.json(); console.info('Search cache:',JSON.stringify({keyword,source:'memory',elapsedMs:Date.now()-started})); return json({...body,items:(body.items||[]).map(item=>applyVideoWeight(item)).sort((a,b)=>b.videoWeight-a.videoWeight)}); }
  const persistentKey='result-v7-attribution:'+keyword;
  const persistent=url.searchParams.get('refresh')==='1'?null:await searchStorage.get(persistentKey);
  if(persistent?.expires>Date.now()){console.info('Search cache:',JSON.stringify({keyword,source:'persistent',elapsedMs:Date.now()-started}));return json({...persistent.body,items:(persistent.body.items||[]).map(item=>applyVideoWeight(item)).sort((a,b)=>b.videoWeight-a.videoWeight)},200);}
  const respond = (items, source, maxAge) => {
    signal.throwIfAborted();
    const failedBvids=items.filter(item=>item.metadataComplete===false).map(item=>item.bvid);
    if(failedBvids.length)return json({success:true,keyword,items,source,incomplete:true,failedBvids});
    console.info('Search summary:',JSON.stringify({keyword,success:true,items:items.length,elapsedMs:Date.now()-started,source}));
    const response = json({success:true,keyword,items,source},200,{'Cache-Control':`public, max-age=${maxAge}`});
    context.waitUntil(searchStorage.put(persistentKey,{body:{success:true,keyword,items,source},expires:Date.now()+maxAge*1000}));
    context.waitUntil(cache.put(cacheKey,response.clone()));
    return response;
  };
  try {
    for(const variant of songSearchVariants(keyword)) {
      const items=await searchBilibili(variant, signal);
      if(items.length)return respond(items,'bilibili',1800);
    }
    return respond([], 'bilibili', 1800);
  } catch(error) {
    signal.throwIfAborted();
    console.warn('Bilibili search failed:',JSON.stringify({keyword,elapsedMs:Date.now()-started,message:error?.message,searchRejected:!!error.searchRejected}));
    return json({success:false,message:'主搜索失败：'+(error?.message||'服务不可用'),searchRejected:!!error.searchRejected,searchStrategy:searchPolicy.snapshot()},502);
  }
}
export default {
 async fetch(request,env,context){
  const url=new URL(request.url);
  if(url.pathname==='/api/health')return json({service:'nicokara-atlas',success:true});
  if(request.method==='OPTIONS'&&url.pathname==='/api/bilibili-search')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type'}});
  if(url.pathname==='/api/bilibili-collection' && request.method==='GET')return readCollection(request);
  if(url.pathname==='/api/bilibili-source' && request.method==='GET')return readSourcePage(request);
  if(url.pathname==='/api/bilibili-search')return handleSearch(request,context);
  return env.ASSETS.fetch(request);
 }
};
