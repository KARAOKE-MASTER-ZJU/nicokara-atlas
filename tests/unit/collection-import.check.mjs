import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {readCollection} from '../../worker/collection.mjs';
import {matchesSongTitle,resourceIdentity} from '../../shared/rules/search-rules.mjs';
import {videoSourceTags,sourceImportCandidates} from '../../shared/rules/new-resource-rules.mjs';
import {calculateVideoWeight} from '../../worker/video-weight.mjs';
import {collectionWeightChanges} from '../../server/resources/collection-weights.mjs';
test('manual video imports omit single-page captions and retain multipart captions',()=>{
 for(const parts of [[{page:1,part:'Separate caption'}],[{page:1,part:'Off Vocal'},{page:2,part:'On Vocal'}]]){
  const videos=[],track={id:'song',title:'Song',aliases:[]};
  const context=vm.createContext({tracks:[track],versions:[{id:'v',trackId:'song'}],videos,formatDuration:String,markNewResource(){},pendingDurationResources:new WeakSet(),window:{NicokaraNewResources:{videoSourceTags,isExistingResource:()=>false,tagNewResources(){}}}});
  vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
  context.addCollectionResource({bvid:'BV1qs411Z7KX',title:'Video title',parts},parts[0],track);
  assert.equal(videos[0].title,parts.length===1?'Video title':'Video title / Off Vocal');
  assert.equal(videos[0].sourcePartTitle,parts[0].part);
 }
});
test('collection import appears under resource search',()=>{
 const context=vm.createContext({vocalProgressPanel:()=>'',resourceCheckProgressPanel:()=>'',importReviewPanel:()=>'',scheduledTasksPanel:()=>'',tracks:[],videos:[],versionsByTrack:new Map(),resourceSearchJob:null,resourceSearchSubmitting:false,tags:[],norm:String,esc:String,searchTerms:()=>[],sortSongSearchResults:rows=>rows});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/app/tasks/manual-resource-import.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),context);
 const markup=context.resourceSearchPage();
 assert.match(markup,/<h1>任务中心<\/h1>/);
 assert.match(markup,/id="sourceImportStart"/);
 assert.match(markup,/链接导入/);
 assert.doesNotMatch(markup,/id="collectionRead"/);
 assert.match(markup,/data-resource-start/);
 assert.doesNotMatch(fs.readFileSync('src/app/imports/collection-import.js','utf8'),/data-admin-mode/);
});
test('fuzzy candidates use official titles only and clean Vocal suffixes',()=>{
 const context=vm.createContext({tracks:[{id:'cutie',title:'Cutie Panther',aliases:[]},{id:'snow',title:'Snow halation',aliases:['スノーハレーション']},{id:'other',title:'全く別の歌',aliases:[]} ]});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 assert.equal(context.collectionSearchCandidates('Cutie Panter (off Vocal)')[0].track.id,'cutie');
 assert.equal(context.collectionSearchCandidates('Cutie Panter (off Vocal)')[0].kind,'模糊匹配');
 assert.equal(context.collectionSearchCandidates('Cutie Panther (off Vocal+ハモリ)')[0].kind,'精确匹配');
 assert.equal(context.collectionSearchCandidates('スノーハレション').length,0);
 assert.equal(context.collectionSearchCandidates('Snow')[0].kind,'包含匹配');
 assert.equal(context.collectionSearchCandidates('xyzxyzxyz').length,0);
 assert.equal(context.collectionSearchCandidates('').length,0);
});

test('exact matches are collapsed while rows needing confirmation stay visible',()=>{
 const context=vm.createContext({tracks:[{id:'cutie',title:'Cutie Panther'}],esc:String});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 const rows=[{part:{page:1,part:'Cutie Panther'},trackId:'cutie'},{part:{page:2,part:'Cutie Panter'},trackId:''}];
 const markup=context.collectionResultsMarkup(rows);
 const collapsed=markup.match(/<details class="collection-exact-matches">([\s\S]*?)<\/details>/)[1];
 assert.match(collapsed,/精确匹配 1 个分P/);assert.match(collapsed,/data-collection-row="0"/);
 assert.doesNotMatch(collapsed,/data-collection-row="1"/);
 const pending=markup.split('</details>')[1];assert.match(pending,/需要确认 1 个分P/);assert.match(pending,/data-collection-row="1"/);
 assert.doesNotMatch(markup,/<details[^>]*\bopen\b/);
 assert.match(context.collectionResultsMarkup([rows[0]]),/全部分P已精确匹配/);
 assert.doesNotMatch(context.collectionResultsMarkup([rows[1]]),/collection-exact-matches/);
});

test('unmatched rows visibly show fuzzy songs and only import after a user selects one',async()=>{
 const track={id:'cutie',title:'Cutie Panther',aliases:[]}, tracks=[track], versions=[],videos=[];
 const status={},confirm={},input={dataset:{matchSearch:'0'},value:''},summary={},rowStatus={},cancel={dataset:{matchCancel:'0'}};
 const article={querySelector:()=>rowStatus,querySelectorAll:()=>[input,cancel],remove(){}};
 const holder={innerHTML:'',closest:()=>article,querySelectorAll(){
  this.buttons=[...this.innerHTML.matchAll(/data-candidate-track="([^"]+)"/g)].map(match=>({dataset:{candidateTrack:match[1]}}));return this.buttons;
 }};
 const results={innerHTML:'',querySelector(selector){return selector.includes('data-match-candidates')?holder:selector.includes('data-match-summary')?summary:article;},querySelectorAll(selector){return selector.includes('data-match-search')?[input]:selector.includes('data-match-cancel')?[cancel]:[];}};
 const read={},elements={collectionRead:read,collectionStatus:status,collectionResults:results,collectionConfirm:confirm,collectionUrl:{value:'https://www.bilibili.com/video/BV1qs411Z7KX/'}};
 let persisted=0;
 const context=vm.createContext({tracks,versions,videos,document:{getElementById:id=>elements[id]},searchApiBase:'',esc:String,norm:s=>s.toLowerCase(),formatDuration:String,pendingDurationResources:new WeakSet(),markNewResource(){},ensureVocalTagDefinitions(){},rebuildIndexes(){},persistLibrary(){persisted++;},fetch:async()=>Response.json({item:{bvid:'BV1qs411Z7KX',title:'合集',parts:[{page:1,part:'Cutie Panter (off Vocal)',duration:123}]}}),window:{NicokaraSearchRules:{matchesSongTitle},NicokaraNewResources:{videoSourceTags,sourceImportCandidates,isExistingResource:()=>false,tagNewResources(){}}}});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 context.bindCollectionImport();await read.onclick();
 assert.match(holder.innerHTML,/Cutie Panther/);assert.match(holder.innerHTML,/模糊匹配 · 需确认/);
 confirm.onclick();assert.equal(videos.length,0);
 input.value='Snow';input.oninput();assert.match(summary.textContent,/没有找到候选/);
 input.value='Cutie';input.oncompositionstart();input.oninput();assert.equal(holder.buttons.length,0);
 input.oncompositionend();assert.match(holder.innerHTML,/Cutie Panther/);
 holder.buttons[0].onclick();assert.match(rowStatus.textContent,/已手动选择/);
 assert.match(holder.innerHTML,/aria-pressed="true"/);
 confirm.onclick();assert.equal(videos.length,1);assert.equal(persisted,1);
});
test('collection endpoint validates links and preserves pages',async()=>{
 let called=0;
 const fetcher=async url=>{called++;assert.equal(url,'https://api.bilibili.com/x/web-interface/view?bvid=BV1qs411Z7KX');return Response.json({code:0,data:{bvid:'BV1qs411Z7KX',title:'合集',owner:{name:'UP',mid:123},pages:[{page:1,part:'Song',duration:120},{page:2,part:'Other',duration:130}]}});};
 const response=await readCollection(new Request('https://atlas/api/bilibili-collection?url='+encodeURIComponent('https://www.bilibili.com/video/BV1qs411Z7KX/?p=2')),fetcher);
 assert.equal(response.status,200);assert.equal((await response.json()).item.parts.length,2);
 assert.equal((await readCollection(new Request('https://atlas/api/bilibili-collection?url=https://evil.com/video/BV1qs411Z7KX/'),fetcher)).status,400);assert.equal(called,1);
 assert.equal((await readCollection(new Request('https://atlas/api/bilibili-collection?url='+encodeURIComponent('https://www.bilibili.com/video/BV1qs411Z7KX/')),async()=>Response.json({code:-404}))).status,502);
});
test('ignores aliases, leaves ambiguity unresolved and imports weighted resources',()=>{
 const tracks=[{id:'a',title:'Song',aliases:['別名']},{id:'b',title:'Other',aliases:[]}],versions=[],videos=[];
 const context=vm.createContext({tracks,versions,videos,norm:s=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu,''),formatDuration:s=>String(s),pendingDurationResources:new WeakSet(),markNewResource:()=>{},window:{NicokaraSearchRules:{matchesSongTitle},NicokaraNewResources:{videoSourceTags,isExistingResource:(url,rows)=>rows.some(row=>resourceIdentity(row.url)===resourceIdentity(url)),tagNewResources:()=>{}}}});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 assert.equal(context.collectionMatches('別名').length,0);assert.equal(context.collectionMatches('unknown').length,0);
 tracks.push({id:'c',title:'Song',aliases:[]});assert.equal(context.collectionMatches('Song').length,2);
 const item={bvid:'BV1qs411Z7KX',title:'合集',author:'UP',videoWeight:123.45},part={page:2,part:'Song',duration:123};
 assert.equal(context.addCollectionResource(item,part,tracks[0]),true);assert.equal(videos[0].songVersionId,versions[0].id);assert.match(videos[0].url,/\?p=2$/);
 assert.equal(videos[0].priority,123.45);
 assert.equal(context.addCollectionResource(item,part,tracks[0]),false);assert.equal(videos.length,1);assert.equal(tracks.length,3);
 assert.equal(context.addCollectionResource(item,part,tracks[2]),true);assert.equal(videos.length,2);
 assert.notEqual(videos[0].songVersionId,videos[1].songVersionId);
 assert.equal(context.addCollectionResource(item,part,tracks[2]),false);
});

test('shared weighting uses favorites, time and collection statistics',async()=>{
 const now=1800000000,published=now-86400*70;
 assert.equal(calculateVideoWeight(1000,50,published,now),46.89);
 assert.equal(calculateVideoWeight(1000,50,0,now),0);
 const response=await readCollection(new Request('http://localhost/api/bilibili-collection?url=https://www.bilibili.com/video/BV1qs411Z7KX/'),async()=>Response.json({code:0,data:{bvid:'BV1qs411Z7KX',title:'合集',pubdate:published,stat:{view:1000,favorite:50},pages:[{page:1,part:'Song',duration:123}]}}));
 const item=(await response.json()).item;
 assert.equal(item.play,1000);assert.equal(item.favorites,50);assert.equal(item.videoWeight,calculateVideoWeight(1000,50,published));
});

test('backfill only updates zero-weight collection resources and groups requests by BV',async()=>{
 const videos=[{id:'video-collection-a',priority:0,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=1'},{id:'video-collection-b',priority:0,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=2'},{id:'video-auto-a',priority:0,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=3'},{id:'video-collection-c',priority:9,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=4'}];
 let loads=0;
 const plan=await collectionWeightChanges(videos,async()=>{loads++;return{videoWeight:200};});
 assert.equal(loads,1);assert.equal(plan.changes.length,2);assert.equal(plan.failures.length,0);
 assert.equal(plan.changes[0].fields[0].before.value,0);assert.equal(plan.changes[0].fields[0].after.value,200);
 assert.equal(videos[0].priority,0);
 const failed=await collectionWeightChanges(videos,async()=>{throw new Error('network');});
 assert.equal(failed.changes.length,0);assert.equal(failed.failures.length,1);
});

test('browser backfills old local imports after startup, preserving existing nonzero weights',async()=>{
 const videos=[{id:'video-collection-a',priority:0,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=1'},{id:'video-collection-b',priority:10,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=2'}];
 let fetched=0,persisted=0,rendered=0;
 const context=vm.createContext({videos,editMode:false,hasUnsavedEditChanges:()=>false,page:'library',searchApiBase:'',AbortSignal,fetch:async()=>{fetched++;return Response.json({item:{bvid:'BV1qs411Z7KX',videoWeight:200}});},rebuildIndexes(){},persistLibrary(){persisted++;},render(){rendered++;}});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 await context.backfillCollectionResourceWeights();
 assert.equal(videos[0].priority,200);assert.equal(videos[1].priority,10);assert.equal(fetched,1);assert.equal(persisted,1);assert.equal(rendered,1);
 await context.backfillCollectionResourceWeights();assert.equal(fetched,1);
 videos[0].priority=0;context.editMode=true;await context.backfillCollectionResourceWeights();assert.equal(fetched,1);
});

test('zero favorites are a completed calculation and do not trigger repeated backfills',async()=>{
 const videos=[{id:'video-collection-zero',priority:0,url:'https://www.bilibili.com/video/BV1qs411Z7KX/?p=1'}];
 let fetched=0;
 const context=vm.createContext({videos,editMode:false,hasUnsavedEditChanges:()=>false,page:'library',searchApiBase:'',AbortSignal,fetch:async()=>{fetched++;return Response.json({item:{bvid:'BV1qs411Z7KX',videoWeight:0,weightMetadata:{version:'favorites-time365-collection5-v1',favorites:0}}});},rebuildIndexes(){},persistLibrary(){},render(){}});
 vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 await context.backfillCollectionResourceWeights();await context.backfillCollectionResourceWeights();
 assert.equal(fetched,1);assert.equal(videos[0].weightMetadata.favorites,0);
 const plan=await collectionWeightChanges(videos,async()=>{throw Error('unnecessary fetch');});
 assert.equal(plan.collections,0);
});

test('single-character songs require the complete title rather than substring matches',()=>{
 const context=vm.createContext({tracks:[{id:'one',title:'唱'},{id:'long',title:'唱歌'}]});vm.runInContext(fs.readFileSync('src/app/imports/collection-import.js','utf8'),context);
 assert.ok(!context.collectionSearchCandidates('演唱歌曲').some(x=>x.track.id==='one'));assert.equal(context.collectionSearchCandidates('唱')[0].track.id,'one');assert.ok(!context.collectionCandidateAllowed('演唱歌曲',{title:'唱'}));
});

test('blocked video details use a signed anonymous session and preserve all pages and tags',async()=>{
 const calls=[];const id='BV1gDpu6zEDg';
 const fetcher=async(url,options)=>{
  const u=new URL(url);calls.push(u);
  if(u.pathname==='/x/web-interface/view')return new Response('blocked',{status:412});
  if(u.hostname==='www.bilibili.com')return new Response('',{headers:{'set-cookie':'buvid3=anonymous; Path=/'}});
  if(u.pathname==='/x/frontend/finger/spi')return Response.json({code:0,data:{b_4:'four'}});
  if(u.pathname==='/x/web-interface/nav')return Response.json({code:-101,data:{wbi_img:{img_url:'https://x/'+'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'}}});
  if(u.pathname==='/x/tag/archive/tags')return Response.json({code:0,data:[{tag_name:'ニコカラ'}]});
  assert.equal(u.pathname,'/x/web-interface/wbi/view');assert.match(u.searchParams.get('w_rid'),/^[a-f0-9]{32}$/);assert.match(options.headers.Cookie,/buvid3=anonymous/);assert.match(options.headers.Cookie,/buvid4=four/);
  return Response.json({code:0,data:{bvid:id,title:'Song',videos:2,owner:{name:'UP',mid:123},stat:{view:100,favorite:10},pubdate:100,pages:[{page:1,part:'On Vocal',duration:120},{page:2,part:'Off Vocal',duration:121}]}});
 };
 let admissions=0;
 const policy={run:async operation=>{admissions++;return operation();}};
 const request=()=>new Request('http://localhost/api/bilibili-collection?bulk=1&url=https://www.bilibili.com/video/'+id+'/');
 for(let i=0;i<2;i++){
  const response=await readCollection(request(),fetcher,{policy});assert.equal(response.status,200);const {item}=await response.json();assert.equal(item.metadataComplete,true);assert.equal(item.parts.length,2);assert.equal(item.uploaderId,'123');assert.deepEqual(item.tags,['ニコカラ']);assert.equal(item.favorites,10);
 }
 assert.equal(calls.filter(u=>u.pathname==='/x/web-interface/nav').length,1);assert.equal(admissions,calls.length);
});

for(const [reply,expected] of [
 [()=>new Response('blocked',{status:412}),{httpStatus:412,code:'BILIBILI_REQUEST_REJECTED'}],
 [()=>Response.json({code:-352,message:'风控校验失败'}),{upstreamCode:-352,code:'BILIBILI_REQUEST_REJECTED'}],
 [()=>Response.json({code:0,data:{v_voucher:'challenge'}}),{code:'BILIBILI_REQUEST_REJECTED'}],
 [()=>Response.json({code:-404,message:'视频不存在'}),{upstreamCode:-404,code:'BILIBILI_UPSTREAM_ERROR'}],
 [()=>new Response('unavailable',{status:503}),{httpStatus:503,code:'BILIBILI_UPSTREAM_ERROR'}]
])test('collection errors retain HTTP/API codes and the failing stage '+JSON.stringify(expected),async()=>{
 const result=await readCollection(new Request('http://localhost/api/bilibili-collection?bulk=1&url=https://www.bilibili.com/video/BV1gDpu6zEDg/'),async url=>new URL(url).hostname==='www.bilibili.com'?new Response('blocked',{status:412}):reply(),{policy:{run:operation=>operation()}});
 assert.equal(result.status,502);const body=await result.json();assert.match(body.message,/HTTP|code|验证/);assert.equal(body.retryable,true);
 if(expected.code==='BILIBILI_REQUEST_REJECTED')assert.match(body.message,/风控拦截/);
 else {for(const [key,value] of Object.entries(expected))assert.equal(body[key],value);assert.equal(body.stage,'视频详情');}
});

test('signed video details never import incomplete or mismatched metadata and tag failures stay distinct',async()=>{
 for(const mode of ['pages','identity','tags']){
  const fetcher=async url=>{
   const u=new URL(url);
   if(u.pathname==='/x/tag/archive/tags')return new Response('blocked',{status:412});
   return Response.json({code:0,data:{bvid:mode==='identity'?'BV1qs411Z7KX':'BV1gDpu6zEDg',title:'Song',videos:mode==='pages'?2:1,pages:[{page:1,part:'Song',duration:120}]}});
  };
  const result=await readCollection(new Request('http://localhost/api/bilibili-collection?bulk=1&url=https://www.bilibili.com/video/BV1gDpu6zEDg/'),fetcher,{policy:{run:operation=>operation()}});
  assert.equal(result.status,502);const body=await result.json();assert(!body.item);assert.equal(body.code,mode==='tags'?'BILIBILI_REQUEST_REJECTED':'VIDEO_METADATA_INCOMPLETE');if(mode==='tags')assert.equal(body.stage,'视频标签');
 }
 const controller=new AbortController();
 await assert.rejects(readCollection(new Request('http://localhost/api/bilibili-collection?url=https://www.bilibili.com/video/BV1gDpu6zEDg/',{signal:controller.signal}),async()=>{controller.abort();throw Error('cancelled');}),{name:'AbortError'});
});

test('manual video reading bypasses tag discovery while keeping complete part metadata',async()=>{
 const calls=[];const response=await readCollection(new Request('http://localhost/api/bilibili-collection?bulk=1&manual=1&url=https://www.bilibili.com/video/BV1gDpu6zEDg/'),async url=>{calls.push(url);return Response.json({code:0,data:{bvid:'BV1gDpu6zEDg',title:'普通视频',videos:2,pages:[{page:1,part:'On Vocal',duration:5},{page:2,part:'Off Vocal',duration:5}]}});},{policy:{run:operation=>operation()}});
 assert.equal(response.status,200);const {item}=await response.json();assert.equal(calls.length,1);assert.equal(item.parts.length,2);assert.deepEqual(item.tags,[]);assert.equal(item.metadataComplete,true);
});
