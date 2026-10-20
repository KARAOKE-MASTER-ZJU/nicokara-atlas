import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyVocal,applyVocalResult,canonicalVocalUrl,publicVocalJob,createVocalJob} from './vocal-jobs.mjs';
import {addExclusiveVideoTag} from '../../shared/rules/tag-rules.mjs';
import {publicAudioInfo,fetchPublicAudio} from './vocal-audio.mjs';
const item={videoId:'a',url:'https://www.bilibili.com/video/BVTEST/'};
const library=()=>({tags:[],videos:[{id:'a',url:item.url,tagIds:['vocal-unmarked','manual']}]});
test('unmarked resources awaiting review enter automatic jobs and keep their review tag after detection',async()=>{
 const data=library();data.videos[0].tagIds.push('pending-review');
 const client={release(){},async query(sql,args){
  if(sql.startsWith('SELECT data FROM'))return {rows:[{data}]};
  if(sql.startsWith('INSERT INTO vocal_jobs'))return {rows:[{id:args[0],items:JSON.parse(args[1]),completed:0,elapsed_seconds:0}]};
  return {rows:[]};
 }};
 assert.equal((await createVocalJob({connect:async()=>client},['a'],null)).total,1);
 for(const mean of [.002,.04,.006]){
  const copy=structuredClone(data);
  assert.notEqual(applyVocalResult(copy,item,{mean,coverage:.2}).outcome,'skipped');
  assert(copy.videos[0].tagIds.includes('pending-review'));
 }
 for(const label of ['on','off']){
  const copy=structuredClone(data);copy.videos[0].tagIds.push(label);
  assert.equal(applyVocalResult(copy,item,{mean:.04,coverage:1}).outcome,'skipped');
 }
});
test('manual relabel jobs snapshot selected labels while automatic jobs retain their existing eligibility rules',async()=>{
 const data=library();data.videos[0].tagIds=['on','pending-review'];
 const client={release(){},async query(sql,args){
  if(sql.startsWith('SELECT data FROM'))return {rows:[{data}]};
  if(sql.startsWith('INSERT INTO vocal_jobs'))return {rows:[{id:args[0],items:JSON.parse(args[1]),completed:0,elapsed_seconds:0}]};
  return {rows:[]};
 }};
 const pool={connect:async()=>client};
 await assert.rejects(createVocalJob(pool,['a'],null),{status:400});
 const job=await createVocalJob(pool,['a'],null,{relabel:true});assert.equal(job.total,1);
});
test('explicit relabeling handles existing vocal and review labels but preserves later manual edits',()=>{
 for(const tags of [['on','manual'],['off'],['pending-review','vocal-unmarked'],['vocal-pending-confirmation']]){
  const data=library();data.videos[0].tagIds=[...tags];
  const selected={...item,relabel:true,expectedTags:[...tags].sort()};
  assert.equal(applyVocalResult(data,selected,{mean:.04,coverage:.8}).label,'on');
  assert(data.videos[0].tagIds.includes('on'));
  if(tags.includes('pending-review'))assert(data.videos[0].tagIds.includes('pending-review'));
  data.videos[0].tagIds.push('new-manual-tag');const before=structuredClone(data);
  assert.equal(applyVocalResult(data,selected,{mean:.001,coverage:0}).outcome,'skipped');assert.deepEqual(data,before);
 }
});
test('frozen mean and strictly greater than 60% boundaries',()=>{
 for(const [mean,coverage,want] of [[.004,0,'off'],[.004001,1,'review'],[.03,0,'on'],[.01,.6,'review'],[.01,.600001,'on'],[.0099,1,'review'],[null,1,'review'],[NaN,1,'review'],[.02,Infinity,'review']])assert.equal(classifyVocal(mean,coverage),want);
});
test('automatic tags preserve manual tags and uncertainty remains searchable',()=>{
 for(const [mean,label] of [[.002,'off'],[.04,'on'],[.006,'review']]){
  const data=library();data.videos[0].tagIds.push('vocal-pending-confirmation');
  assert.equal(applyVocalResult(data,item,{mean,coverage:.2}).label,label);
  assert.ok(data.videos[0].tagIds.includes('manual'));
  assert.deepEqual(data.videos[0].tagIds,label==='review'?['manual','vocal-pending-confirmation']:['manual',label]);
  if(label==='review')assert.equal(data.tags.find(t=>t.id==='vocal-pending-confirmation').name,'Vocal待确认');
 }
 assert.deepEqual(addExclusiveVideoTag(['manual','vocal-unmarked','vocal-pending-confirmation'],'on'),['manual','on']);
});
test('background result never replaces manually changed or deleted resources',()=>{
 for(const edit of [d=>d.videos[0].tagIds=['on'],d=>d.videos[0].url+='?p=2',d=>d.videos=[]]){
  const data=library();edit(data);const before=structuredClone(data);
  assert.equal(applyVocalResult(data,item,{mean:.002,coverage:0}).outcome,'skipped');assert.deepEqual(data,before);
 }
});
test('canonical download links reject other hosts and invalid parts',()=>{
 assert.equal(canonicalVocalUrl(item.url+'?p=2&foo=x'),item.url+'?p=2');
 for(const url of ['https://evil.com/video/BVTEST/','https://www.bilibili.com.evil.com/video/BVTEST/','https://www.bilibili.com/video/BVTEST/?p=-1'])assert.equal(canonicalVocalUrl(url),null);
});
test('progress exposes counts and ETA without actor, URLs or raw results',()=>{
 const row={id:'j',items:[item,item,item],completed:1,elapsed_seconds:20,actor:{secret:1},results:[item]};
 const result=publicVocalJob(row);assert.equal(result.estimated_seconds,40);assert.equal(result.total,3);
 assert.equal(result.items,undefined);assert.equal(result.actor,undefined);assert.equal(result.results,undefined);
});
test('public audio fallback selects the correct part and accepts only audio CDN URLs',async()=>{
 const video={bvid:'BVTEST',title:'Title',pages:[{page:1,cid:1,duration:100},{page:2,cid:2,duration:200}]};
 const play={dash:{audio:[{id:1,baseUrl:'https://upos.bilivideo.com/audio.m4s'},{id:2,baseUrl:'http://localhost/private'}]}};
 const info=publicAudioInfo(item.url+'?p=2',video,play);assert.equal(info.duration,200);assert.equal(info.formats.length,1);assert.equal(info.formats[0].vcodec,'none');
 assert.throws(()=>publicAudioInfo(item.url+'?p=3',video,play),/分P不存在/);
 const urls=[];await fetchPublicAudio(item.url+'?p=2',new AbortController().signal,async url=>{urls.push(url);return Response.json({code:0,data:urls.length===1?video:play});});
 assert.equal(new URL(urls[1]).searchParams.get('cid'),'2');
 await assert.rejects(fetchPublicAudio(item.url,new AbortController().signal,async()=>Response.json({code:-352,data:{v_voucher:'test'}})),/需要验证/);
});

test('all Vocal states replace every other Vocal state and preserve unrelated tags',()=>{
 const states=['on','off','vocal-unmarked','vocal-pending-confirmation'];
 for(const chosen of states)assert.deepEqual(addExclusiveVideoTag(['manual',...states],chosen),['manual',chosen]);
 assert.deepEqual(addExclusiveVideoTag(['manual','on'],'other'),['manual','on','other']);
});
