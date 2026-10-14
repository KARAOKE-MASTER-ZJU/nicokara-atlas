import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichVideoDuration,configureSearchPolicy } from '../worker/index.js';
let policyClock=1000;
configureSearchPolicy({now:()=>policyClock,random:()=>0,sleep:async ms=>{policyClock+=ms;}});

const item = {bvid:'BVtest',duration:'',parts:[{page:1,part:'On',duration:''},{page:2,part:'Off',duration:''}]};
test('preserves stable uploader ID when uploader changes their name',async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({code:0,data:{owner:{mid:123456,name:'Changed'},duration:240,pages:[{page:1,duration:240}]}});
 try{const result=await enrichVideoDuration({...item,author:'Old'});assert.equal(result.uploaderId,'123456');assert.equal(result.author,'Old');}finally{globalThis.fetch=original;}
});
test('falls back to page list when view is blocked', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async url=>String(url).includes('/pagelist') ? Response.json({code:0,data:[{page:1,part:'On',duration:245},{page:2,part:'Off',duration:240}]}) : new Response('',{status:412});
  try {const result=await enrichVideoDuration(item);assert.equal(result.duration,'8:05');assert.deepEqual(result.parts.map(p=>p.duration),['4:05','4:00']);} finally {globalThis.fetch=original;}
});
test('reads public video page when both API endpoints are blocked', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async url=>String(url).includes('www.bilibili.com/video/') ? new Response('window.__INITIAL_STATE__={"videoData":{"duration":485,"pages":[{"page":1,"duration":245},{"page":2,"duration":240}]}};(function(){})();') : new Response('',{status:412});
  try {const result=await enrichVideoDuration(item);assert.deepEqual(result.parts.map(p=>p.duration),['4:05','4:00']);assert.equal(result.parts[0].part,'On');} finally {globalThis.fetch=original;}
});
test('preserves known values if all duration sources fail', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async()=>new Response('',{status:412});
  try {assert.deepEqual(await enrichVideoDuration(item),{...item,uploaderId:null});} finally {globalThis.fetch=original;}
});

test('visitor initialization failure does not prevent a working primary search', async () => {
  const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
  const worker=(await import('../worker/index.js?session-test')).default;
  const paths=[];
  globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
  globalThis.fetch=async url=>{
    const path=new URL(url).pathname;paths.push(path);
    if(path==='/')return new Response('');
    if(path==='/x/frontend/finger/spi')return new Response('',{status:412});
    if(path==='/x/web-interface/search/type')return Response.json({code:0,data:{result:[]}});
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    const response=await worker.fetch(new Request('http://127.0.0.1:8787/api/bilibili-search?keyword=Test'),{}, {waitUntil(){}});
    const result=await response.json();
    assert.equal(result.source,'bilibili');
    assert.equal(result.success,true);
    assert.ok(paths.includes('/x/web-interface/search/type'));
    assert.equal(paths.includes('/x/web-interface/nav'),false);
  } finally {globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});


for(const host of ['http://localhost:8787','https://nicokara-atlas.nsh1ro.workers.dev'])test('primary failure never uses community search: '+host,async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const worker=(await import('../worker/index.js?host='+encodeURIComponent(host))).default;const calls=[];
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async url=>{calls.push(String(url));throw new Error('Network unavailable');};
 try{const response=await worker.fetch(new Request(host+'/api/bilibili-search?keyword=Test'),{}, {waitUntil(){}});assert.equal(response.status,502);assert.equal((await response.json()).success,false);assert.equal(calls.length,1);assert.ok(calls.every(url=>url.startsWith('https://www.bilibili.com/')));}
 finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
test('primary scans at most two pages per modifier and ignores old fallback cache keys',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const worker=(await import('../worker/index.js?six-pages')).default;const pages=[];let cacheKey='';
 globalThis.caches={default:{match:async request=>{cacheKey=request.url;return null;},put:async()=>{}}};
 globalThis.fetch=async url=>{
  const parsed=new URL(url);
  if(parsed.pathname==='/')return new Response('',{headers:{'set-cookie':'buvid3=test'}});
  if(parsed.pathname==='/x/frontend/finger/spi')return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  if(parsed.pathname.includes('/search/type')){pages.push(Number(parsed.searchParams.get('page')));return Response.json({code:0,data:{result:[{bvid:'BVtest',title:'Test ニコカラ',tag:'ニコカラ',duration:180}]}});}
  if(parsed.pathname.endsWith('/view'))return Response.json({code:0,data:{pages:[{page:1,duration:180}]}});
  throw new Error('Unexpected '+url);
 };
 try{const response=await worker.fetch(new Request('http://localhost/api/bilibili-search?keyword=Test'),{}, {waitUntil(){}});assert.equal(response.status,200);assert.equal((await response.json()).source,'bilibili');assert.equal(Math.max(...pages),2);assert.equal(pages.length,16);assert.ok(cacheKey.includes('search-adaptive-v9-ordinary-two-pages'));}
 finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
test('ordinary search finds 卡拉OK and prioritizes ニコカラ for Fancy You',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const worker=(await import('../worker/index.js?fancy-you-karaoke')).default;
 const keywords=[];
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async value=>{
  const url=new URL(value);
  if(url.pathname==='/')return new Response('',{headers:{'set-cookie':'buvid3=test'}});
  if(url.pathname.endsWith('/spi'))return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  if(url.pathname.endsWith('/view'))return Response.json({code:0,data:{pages:[{page:1,duration:180}]}});
  if(url.pathname.endsWith('/search/type')){
   const keyword=url.searchParams.get('keyword');keywords.push(keyword);
   const result=keyword==='Fancy You ニコカラ'?[{bvid:'BVnicokara',title:'【ニコカラ】「Fancy You」',tag:'',duration:180,play:1}]:keyword==='Fancy You 卡拉OK'?[{bvid:'BV1QYWgeeE64',title:'【卡拉OK/拯救纯K】「Fancy You」 Hi-Res 48/24 少女☆歌劇 スタァライト九九組',tag:'',duration:180,play:100000}]:[];
   return Response.json({code:0,data:{result,numPages:1}});
  }
  throw new Error(`Unexpected request: ${url.pathname}`);
 };
 try{
  const response=await worker.fetch(new Request('http://localhost/api/bilibili-search?keyword=Fancy%20You'),{},{waitUntil(p){p.catch(()=>{});}});
  assert.equal(response.status,200);
  const items=(await response.json()).items;
  assert.deepEqual(items.map(item=>item.bvid),['BVnicokara','BV1QYWgeeE64']);
  assert.ok(keywords.includes('Fancy You 卡拉OK'));
 }finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
test('alternate spellings scan only their first page',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const worker=(await import('../worker/index.js?alternate-one-page')).default;const alternatePages=[];
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async value=>{
  const url=new URL(value);
  if(url.pathname==='/')return new Response('',{headers:{'set-cookie':'buvid3=test'}});
  if(url.pathname.endsWith('/spi'))return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  if(url.pathname.endsWith('/view'))return Response.json({code:0,data:{pages:[{page:1,duration:180}]}});
  if(url.pathname.endsWith('/search/type')){
   const keyword=url.searchParams.get('keyword'),page=Number(url.searchParams.get('page'));
   if(keyword.startsWith('SpaceSong '))alternatePages.push(page);
   const result=keyword==='SpaceSong ニコカラ'?[{bvid:'BV1QYWgeeE64',title:'SpaceSong ニコカラ',tag:'ニコカラ',duration:180}]:[];
   return Response.json({code:0,data:{result}});
  }
  throw new Error(`Unexpected request: ${url.pathname}`);
 };
 try{
  const response=await worker.fetch(new Request('http://localhost/api/bilibili-search?keyword=Space%20Song'),{},{waitUntil(p){p.catch(()=>{});}});
  assert.equal(response.status,200);assert.equal((await response.json()).items.length,1);
  assert.deepEqual([...new Set(alternatePages)],[1]);
 }finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
