import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{configureSearchPolicy,configureSearchStorage} from '../worker/index.js';
test('voucher is failure, successful pages persist and resume, only complete results are cached',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const storage=new Map(),calls=[];let reject=true,clock=1000,homeCalls=0;
 configureSearchPolicy({now:()=>clock,random:()=>0,sleep:async ms=>{clock+=ms;}});
 configureSearchStorage({get:async key=>storage.get(key),put:async(key,value)=>{storage.set(key,value);},delete:async key=>{storage.delete(key);}});
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async value=>{
  const url=new URL(value);
  if(url.pathname==='/'){homeCalls++;return new Response('',{headers:{'set-cookie':'buvid3=test'}});}
  if(url.pathname==='/x/frontend/finger/spi')return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  if(url.pathname.endsWith('/view'))return Response.json({code:0,data:{pages:[{page:1,part:'On Vocal',duration:200}]}});
  assert.equal(url.pathname,'/x/web-interface/search/type');
  assert.equal(url.searchParams.has('w_rid'),false);
  assert.equal(url.searchParams.get('order'),'stow');
  assert.equal(url.searchParams.get('page_size'),'20');
  const page=Number(url.searchParams.get('page')),keyword=url.searchParams.get('keyword');calls.push({keyword,page});
  if(keyword.endsWith('纯k投屏')&&page===2&&reject)return Response.json({code:0,data:{v_voucher:'voucher_test'}});
  return Response.json({code:0,data:{result:keyword.endsWith('纯k投屏')&&page===1?[{bvid:'BVtest',title:'Resume カラオケ',tag:'カラオケ'}]:[]}});
 };
 const request=()=>new Request('http://localhost/api/bilibili-search?keyword=Resume');const context={waitUntil(p){p.catch(()=>{});}};
 try{
  const failed=await worker.fetch(request(),{},context);const body=await failed.json();assert.equal(failed.status,502);assert.equal(body.searchRejected,true);
  assert.equal(storage.get('pages-v9-ordinary-two-pages:Resume').page,2);assert.equal(storage.has('result-v9-ordinary-two-pages:Resume'),false);
  reject=false;const before=calls.length;
  const response=await worker.fetch(request(),{},context);assert.equal(response.status,200);assert.equal((await response.json()).items.length,1);assert.equal(calls[before].page,2);
  assert.equal(homeCalls,2);
  const total=calls.length;assert.equal((await worker.fetch(request(),{},context)).status,200);assert.equal(calls.length,total);
 }finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});

test('completed empty spelling is not searched again after a later spelling is rejected',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const storage=new Map(),calls=[];let reject=true;
 configureSearchStorage({get:async key=>storage.get(key),put:async(key,value)=>{storage.set(key,value);},delete:async key=>{storage.delete(key);}});
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async value=>{
  const url=new URL(value);
  if(url.pathname==='/')return new Response('',{headers:{'set-cookie':'buvid3=test'}});
  if(url.pathname.endsWith('/spi'))return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  assert.equal(url.pathname,'/x/web-interface/search/type');
  const keyword=url.searchParams.get('keyword');calls.push(keyword);
  if(reject&&keyword.startsWith('EmptySpace '))return Response.json({code:-412,message:'blocked'},{status:412});
  return Response.json({code:0,data:{result:[],numPages:1}});
 };
 const request=new Request('http://localhost/api/bilibili-search?keyword=Empty%20Space');
 const context={waitUntil(p){p.catch(()=>{});}};
 try{
  assert.equal((await worker.fetch(request,{},context)).status,502);
  assert.equal(calls.filter(keyword=>keyword.startsWith('Empty Space ')).length,8);
  assert.ok(storage.has('empty-v9-ordinary-two-pages:Empty Space'));
  storage.set('empty-v9-ordinary-two-pages:EmptySpace',{expires:Date.now()+3600000});
  reject=false;
  const before=calls.length;
  assert.equal((await worker.fetch(request,{},context)).status,200);
  assert.equal(calls.filter(keyword=>keyword.startsWith('Empty Space ')).length,8);
  assert.equal(calls.length,before);
 }finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
