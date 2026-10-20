import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { prepareNewResourceParts, tagNewResources, isExistingResource } from '../../shared/rules/new-resource-rules.mjs';

test('letter resource with parenthesized metadata retains both vocal parts',()=>{
 const item={bvid:'BV1kNhq6pEgT',title:'【ニコカラ/ktv字幕】【蓝鸟】 (含分词) 未完成なラブレター  -  恋文乙女純情派 (Lovelive!) 【纯k自用】(On/Off Vocal))',parts:[{page:1,part:'on_vocal_live',duration:'4:04'},{page:2,part:'off_vocal_live',duration:'4:04'}]};
 assert.equal(prepareNewResourceParts('未完成なラブレター',item).length,2);
});

test('keyword tags and strict title boundary both required', () => {
  const item={bvid:'BVtest',title:'「Floral Haven」',tags:['ニコカラ'],parts:[{page:1,part:'On vocal'}]};
  assert.equal(prepareNewResourceParts('Floral Haven',item).length,1);
  assert.equal(prepareNewResourceParts('R',{...item,title:'RAIN'}).length,0);
  assert.equal(prepareNewResourceParts('Floral Haven',{...item,tags:[]}).length,0);
  assert.equal(prepareNewResourceParts('R',{...item,title:'合集',parts:[{page:1,part:'「R」 Off vocal'}]}).length,1);
});
test('new sibling inference and duration screening never mutate old resources', () => {
  const old=[{id:'old',url:'https://www.bilibili.com/video/BVtest/?p=1',tagIds:['off','live'],duration:'0:05'}];
  const original=JSON.stringify(old);
  const added=[{id:'new',url:'https://www.bilibili.com/video/BVtest/?p=2',sourceTitle:'【ニコカラ】R',sourcePartTitle:'字幕',duration:'10:01'}];
  tagNewResources(added,old);
  assert.deepEqual(added[0].tagIds,['on','custom-time-anomaly']);
  assert.equal(JSON.stringify(old),original);
  assert.ok(isExistingResource('https://www.bilibili.com/video/BVtest/',old));
});
test('formal startup, cloud load and new import preserve every original record', () => {
  const library=JSON.parse(fs.readFileSync('tests/fixtures/published-library.json','utf8'));
  const original=JSON.stringify(library);
  const storage=new Map([['nicokara-library',original]]);
  const context=vm.createContext({window:{},URL,console,AbortSignal,setTimeout,clearTimeout,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},location:{protocol:'file:'},document:{querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>({})}});
  for(const file of ['src/vocal-tags.js','src/search-rules.js','src/new-resource-rules.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
  const source=fs.readFileSync('src/standalone.js','utf8').split('// Browser application: bootstrap.')[0];
  vm.runInContext(source,context);
  vm.runInContext('requireUserLogin=()=>true;libraryStorage=localStorage;showEditNotice=()=>{};render=()=>{}',context);
  const payload=()=>vm.runInContext('JSON.stringify({tags:tags.filter(t=>t.id!=="unrecorded"),tracks:tracks.map(t=>({...t,tagIds:t.tagIds.filter(id=>id!=="unrecorded")})),versions,videos})',context);
  assert.deepEqual(JSON.parse(payload()),library);
  vm.runInContext(`applyLibraryData(${original});`,context);
  assert.deepEqual(JSON.parse(payload()),library);
  vm.runInContext('scheduleCloudLibrarySave=()=>{};',context);
  const title=library.tracks[0].title;
  context.input={title:`【ニコカラ】「${title}」`,bvid:'BVNEWTEST',tags:['ニコカラ'],parts:[{page:1,part:'Off vocal',duration:'0:19'},{page:2,part:'字幕',duration:'3:00'}]};
  context.songName=title;
  vm.runInContext("autoImportBilibili(songName,input,null,versions[0].displayName,tracks[0].id)",context);
  const updated=JSON.parse(payload());
  assert.deepEqual(updated.tracks,library.tracks);
  assert.deepEqual(updated.versions,library.versions);
  assert.deepEqual(updated.videos.slice(0,library.videos.length),library.videos);
  assert.equal(updated.videos.length,library.videos.length+2);
  assert.deepEqual(updated.videos.at(-2).tagIds,['off','custom-time-anomaly','pending-review']);
  assert.deepEqual(updated.videos.at(-1).tagIds,['on','pending-review']);
  assert.equal(updated.videos.at(-1).reviewEligible,true);
  vm.runInContext('tracks[0].isNew=false;',context);
  context.wrong={bvid:'BVWRONG',title:`【ニコカラ】前缀${title}后缀`,parts:[{page:1,part:'不相关'}]};
  const result=JSON.parse(vm.runInContext('JSON.stringify(autoImportBilibili(songName,input,null,versions[0].displayName,tracks[0].id))',context));
  assert.equal(result.added.length,0);
  assert.equal(prepareNewResourceParts(title,context.wrong).length,0);
  assert.equal(vm.runInContext('tracks[0].isNew',context),false);
  const markup=vm.runInContext('importCandidateMarkup([{item:input,accepted:2,added:0}])',context);
  assert.ok(markup.includes('已存在，无新增'));
  assert.ok(!markup.includes('前缀'));
});

test('recorded durations survive import, persistence and CSV/text export', async () => {
  const storage=new Map();
  let downloaded;
  const context=vm.createContext({window:{},URL:{createObjectURL:blob=>{downloaded=blob;return 'blob:test'},revokeObjectURL:()=>{}},Blob,console,AbortSignal,setTimeout,clearTimeout,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},location:{protocol:'file:'},document:{querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>({}),createElement:()=>({click(){},remove(){}}),body:{appendChild(){}}}});
  for(const file of ['src/vocal-tags.js','src/search-rules.js','src/new-resource-rules.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
  vm.runInContext(fs.readFileSync('src/standalone.js','utf8').split('// Browser application: bootstrap.')[0],context);
  vm.runInContext('requireUserLogin=()=>true;libraryStorage=localStorage;showEditNotice=()=>{};render=()=>{}',context);
  vm.runInContext("applyLibraryData({tags:[],tracks:[],versions:[],videos:[]});scheduleCloudLibrarySave=()=>{};showEditNotice=()=>{}",context);
  context.item={bvid:'BVduration',title:'【ニコカラ】「Test」',duration:'3:45',parts:[{page:1,part:'',duration:''}]};
  vm.runInContext("autoImportBilibili('Test',item,null,'Singer');batchSelectedTrackIds.add(tracks[0].id);batchSelectedVideoIds.add(videos[0].id)",context);
  assert.equal(JSON.parse(storage.get('nicokara-library')).videos[0].duration,'3:45');
  vm.runInContext("downloadExport('csv',true)",context);
  const csv=await downloaded.text();
  assert.ok(csv.includes('资源链接,视频时长'));
  assert.ok(csv.includes('https://www.bilibili.com/video/BVduration/,3:45'));
  vm.runInContext("downloadExport('text',true)",context);
  assert.ok((await downloaded.text()).includes('时长：3:45'));
  vm.runInContext("downloadExport('csv',false)",context);
  assert.equal((await downloaded.text()).split('\r\n')[0],'歌曲ID,歌曲名称,歌手');
  context.item={bvid:'BVmulti',title:'【ニコカラ】「Test」',duration:'9:00',parts:[{page:1,part:'on vocal',duration:'4:00'},{page:2,part:'off vocal',duration:''}]};
  vm.runInContext("autoImportBilibili('Test',item,null,'Singer')",context);
  const saved=JSON.parse(storage.get('nicokara-library'));
  assert.equal(saved.videos.at(-2).duration,'4:00');
  assert.equal(saved.videos.at(-1).duration,'');
});

test('browser JSONP fills missing page durations before importing search results', async () => {
  const storage=new Map();
  let context;
  const head={appendChild(script){const url=new URL(script.src);assert.equal(url.origin,'https://api.bilibili.com');assert.equal(script.referrerPolicy,'no-referrer');context.window[url.searchParams.get('callback')]({code:0,data:{pages:[{page:1,part:'On',duration:274},{page:2,part:'Off',duration:270}]}});}};
  context=vm.createContext({window:{},URL,console,AbortSignal,setTimeout,clearTimeout,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},location:{protocol:'https:'},document:{head,getElementById:()=>({}),createElement:()=>({remove(){}})}});
  for(const file of ['src/vocal-tags.js','src/search-rules.js','src/new-resource-rules.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
  vm.runInContext(fs.readFileSync('src/standalone.js','utf8').split('// Browser application: bootstrap.')[0],context);
  vm.runInContext('requireUserLogin=()=>true;libraryStorage=localStorage;showEditNotice=()=>{};render=()=>{}',context);
  vm.runInContext('applyLibraryData({tags:[],tracks:[],versions:[],videos:[]});scheduleCloudLibrarySave=()=>{};',context);
  context.response={json:async()=>({success:true,items:[{bvid:'BVtest',title:'【ニコカラ】Test',tag:'ニコカラ',duration:'',parts:[{page:1,part:'On',duration:''},{page:2,part:'Off',duration:''}]}]})};
  await vm.runInContext("readBilibiliSearchResponse(response).then(data=>autoImportBilibili('Test',data.items[0],null,'Singer'))",context);
  assert.deepEqual(JSON.parse(storage.get('nicokara-library')).videos.map(video=>video.duration),['4:34','4:30']);
  assert.equal(Object.keys(context.window).some(key=>key.startsWith('nicokaraDuration')),false);
});

test('selected-song re-search submits IDs to the persistent queue without changing the local library',async()=>{
 const context=vm.createContext({document:{getElementById:()=>null,querySelector:()=>null},localStorage:{getItem:()=>null},batchSelectedTrackIds:new Set(['selected']),batchSelectedVideoIds:new Set(),hasUnsavedEditChanges:()=>false,adminSession:null,page:'library',render(){},showEditNotice(){},resourceSearchSelection:new Set(),cloud:{startResourceSearch:async ids=>{assert.deepEqual(Array.from(ids),['selected']);return{id:'job',status:'queued'};},getResourceSearch:async()=>null}});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),context);
 await vm.runInContext('researchSelectedTracks()',context);
 assert.equal(context.batchSelectedTrackIds.size,0);
 assert.equal(context.editMode,false);
});
