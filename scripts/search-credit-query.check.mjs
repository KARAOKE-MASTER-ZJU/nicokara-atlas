import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{configureSearchPolicy,configureSearchStorage} from '../worker/index.js';
import {resourceSearchQueries} from '../server/resource-jobs.mjs';

test('known singers narrow retrieval, retain song identity, resume after rejection and isolate caches',async()=>{
 const originalFetch=globalThis.fetch,originalCaches=globalThis.caches;
 const storage=new Map(),calls=[];let rejected=true,clock=1000;
 configureSearchPolicy({now:()=>clock,random:()=>0,sleep:async ms=>{clock+=ms;}});
 configureSearchStorage({get:async key=>storage.get(key),put:async(key,value)=>{storage.set(key,value);},delete:async key=>{storage.delete(key);}});
 storage.set('result-v6-ordinary:SongName',{expires:Date.now()+60000,body:{success:true,items:[{bvid:'BVordinary'}]}});
 globalThis.caches={default:{match:async()=>null,put:async()=>{}}};
 globalThis.fetch=async value=>{
  const url=new URL(value);
  if(url.pathname==='/')return new Response('',{headers:{'set-cookie':'buvid3=test'}});
  if(url.pathname==='/x/frontend/finger/spi')return Response.json({code:0,data:{b_3:'test',b_4:'four'}});
  if(url.pathname.endsWith('/view'))return Response.json({code:0,data:{pages:[{page:1,part:'On Vocal',duration:200}]}});
  const keyword=url.searchParams.get('keyword');calls.push(keyword);
  assert.equal(url.searchParams.get('order'),'stow');assert.equal(url.searchParams.get('page'),'1');
  if(keyword==='SongName Band'&&rejected)return Response.json({code:0,data:{v_voucher:'test'}});
  const rows=keyword==='SongName Band'?[{bvid:'BVcredit',title:'【ニコカラ】Band - SongName',tag:'ニコカラ'},{bvid:'BVunrelated',title:'【ニコカラ】DifferentName - Band',tag:'ニコカラ'}]:keyword==='SongName ニコカラ'?[{bvid:'BVbase',title:'【ニコカラ】SongName',tag:'ニコカラ'}]:[];
  return Response.json({code:0,data:{numPages:1,numResults:rows.length,result:rows}});
 };
 const request=()=>new Request('http://localhost/api/bilibili-search?keyword=SongName&performer=Band');
 const context={waitUntil(p){p.catch(()=>{});}};
 try{
  const failed=await worker.fetch(request(),{},context);assert.equal(failed.status,502);
  const checkpoint='pages-v7-credit:'+JSON.stringify(['SongName','Band']);
  assert.equal(storage.get(checkpoint).modifier,5);assert.equal(storage.get(checkpoint).rows.length,1);
  assert(!storage.has('result-v7-credit:'+JSON.stringify(['SongName','Band'])));
  rejected=false;const before=calls.length;
  const result=await (await worker.fetch(request(),{},context)).json();
  assert.deepEqual(calls.slice(before),['SongName Band']);
  assert.deepEqual(new Set(result.items.map(i=>i.bvid)),new Set(['BVbase','BVcredit']));
  assert(!storage.has(checkpoint));
  const complete=calls.length;await worker.fetch(request(),{},context);assert.equal(calls.length,complete);
  const ordinary=await (await worker.fetch(new Request('http://localhost/api/bilibili-search?keyword=SongName'),{},context)).json();
  assert.equal(ordinary.items[0].bvid,'BVordinary');
 }finally{globalThis.fetch=originalFetch;globalThis.caches=originalCaches;}
});
test('canonical title and saved aliases share one singer context without placeholder singer queries',()=>{
 const track={id:'song',title:'Original',aliases:['译名','Original']};
 const queries=resourceSearchQueries(track,[{trackId:'song',displayName:'未添加'},{trackId:'song',displayName:'Band'}]);
 assert.deepEqual(queries.map(q=>q.get('keyword')),['Original','译名']);
 assert(queries.every(q=>q.get('performer')==='Band'));
 assert(resourceSearchQueries(track,[{trackId:'song',displayName:'未知'}]).every(q=>!q.has('performer')));
});
