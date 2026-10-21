import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {detectImportSource,parseImportSource,readSourcePage,signSourceQuery} from '../../worker/source-import.mjs';
import {planSourceImport,sourceCandidateQuery} from '../../shared/rules/new-resource-rules.mjs';
import {readCollection} from '../../worker/collection.mjs';

const bvid='BV1fpv6BaEHD';
const policy={run:async(operation,signal)=>{signal.throwIfAborted();return operation();}};
test('links automatically identify source and ambiguous collections are rejected',()=>{
 for(const [input,kind] of [
 ['https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2','video'],
 ['https://space.bilibili.com/123/upload/video','uploader'],
 ['123','uploader'],
 ['https://space.bilibili.com/123/lists/456?type=season','season'],
 ['https://space.bilibili.com/123/lists/456?type=series','series'],
 ['https://space.bilibili.com/123/channel/seriesdetail?sid=456','series'],
 ['https://space.bilibili.com/123/channel/collectiondetail?sid=456&type=season','season'],
 ['https://space.bilibili.com/123/channel/collectiondetail?sid=456','season'],
 ['https://space.bilibili.com/123/favlist?fid=789','favorite'],
 ['https://www.bilibili.com/medialist/detail/ml789','favorite']])assert.equal(detectImportSource(input).kind,kind);
 assert.throws(()=>detectImportSource('https://space.bilibili.com/123/lists/456'));
 assert.throws(()=>detectImportSource('https://bilibili.com.evil.test/video/BV1fpv6BaEHD/'));
});
test('source input accepts UID and current/legacy collection and favorite links, rejects foreign URLs',()=>{
 assert.deepEqual(parseImportSource('uploader','123'),{mid:'123'});
 assert.deepEqual(parseImportSource('uploader','https://space.bilibili.com/123/upload/video'),{mid:'123'});
 assert.deepEqual(parseImportSource('season','https://space.bilibili.com/123/lists/456?type=season'),{mid:'123',season_id:'456'});
 assert.deepEqual(parseImportSource('series','https://space.bilibili.com/123/channel/seriesdetail?sid=456'),{mid:'123',series_id:'456'});
 assert.deepEqual(parseImportSource('favorite','https://space.bilibili.com/123/favlist?fid=789'),{media_id:'789'});
 assert.deepEqual(parseImportSource('favorite','789'),{media_id:'789'});
 assert.throws(()=>parseImportSource('uploader','https://bilibili.com.evil.test/123'));
 assert.throws(()=>parseImportSource('season','456'));
});
test('UP video pages use signed parameters and an anonymous nav response',async()=>{
 const urls=[];
 const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123&page=2'),{policy,fetcher:async url=>{
  urls.push(url);
  return Response.json(url.includes('/nav?')?{code:-101,data:{wbi_img:{img_url:'https://i.example/'+ 'a'.repeat(32)+'.png',sub_url:'https://i.example/'+'b'.repeat(32)+'.png'}}}:{code:0,data:{list:{vlist:[{bvid,title:'video'}]},page:{count:31}}});
 }});
 const body=await response.json();assert.equal(response.status,200);assert.equal(body.finished,true);assert.equal(body.items[0].bvid,bvid);
 const query=new URL(urls[1]).searchParams;assert.equal(query.get('pn'),'2');assert.equal(query.get('mid'),'123');assert.match(query.get('w_rid'),/^[0-9a-f]{32}$/);
 assert.equal(signSourceQuery({mid:123},{img_url:'https://x/'+'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'},1000),signSourceQuery({mid:123},{img_url:'https://x/'+'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'},1000));
});

test('UP pagination covers all uploads and fingerprints include upload duration and publication time',async()=>{
 const results=[];
 for(const [page,length,created] of [[1,'02:00',100],[2,'03:00',200]]){
  const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?'+new URLSearchParams({kind:'uploader',input:'123',page})),{policy,fetcher:async url=>Response.json(url.includes('/nav?')?{code:0,data:{wbi_img:{img_url:'https://i.example/'+'a'.repeat(32)+'.png',sub_url:'https://i.example/'+'b'.repeat(32)+'.png'}}}:{code:0,data:{list:{vlist:[{bvid,title:'普通标题',length,created}]},page:{count:31}}})});
  assert.equal(response.status,200);const body=await response.json();assert.equal(body.finished,page===2);assert.equal(body.items.length,1);
  results.push(body.items[0]);assert.deepEqual(JSON.parse(body.items[0].sourceSignature),['普通标题',length,null,null,created]);
 }
 assert.notEqual(results[0].sourceSignature,results[1].sourceSignature);
});
for(const kind of ['season','series','favorite'])test(kind+' pagination does not stop after the first page',async()=>{
 const input=kind==='favorite'?'789':'https://space.bilibili.com/123/lists/456';
 for(const page of [1,2]){
  const result=await readSourcePage(new Request('http://localhost/api/bilibili-source?'+new URLSearchParams({kind,input,page})),{policy,fetcher:async()=>Response.json({code:0,data:kind==='favorite'?{medias:[{bvid}],info:{media_count:21},has_more:page===1}:{archives:[{bvid}],page:{total:31}}})});
  assert.equal(result.status,200);assert.equal((await result.json()).finished,page===2);
 }
});
test('rejected and malformed source pages are errors, never successful empty imports',async()=>{
 for(const data of [{code:-352,message:'blocked'},{code:0,data:{page:{total:100}}},{code:0,data:{archives:[],page:{total:100}}}]){
  const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=season&input='+encodeURIComponent('https://space.bilibili.com/123/lists/456')),{policy,fetcher:async()=>Response.json(data)});
  assert.equal(response.status,502);assert.ok((await response.json()).message);
 }
});

test('deleted collections return a structured terminal error; temporary errors stay retryable',async()=>{
 const request=()=>new Request('http://localhost/api/bilibili-source?'+new URLSearchParams({kind:'season',input:'https://space.bilibili.com/123/lists/456'}));
 const missing=await readSourcePage(request(),{policy,fetcher:async()=>Response.json({code:-404,message:'啥都木有'})});
 assert.equal(missing.status,410);
 assert.deepEqual(await missing.json(),{message:'合集不存在或已删除，请移除该订阅或更换来源链接。',code:'SOURCE_NOT_FOUND',retryable:false,upstreamCode:-404});
 for(const [body,status] of [[{code:-352,message:'blocked'},200],[{code:0,data:{v_voucher:'challenge'}},200],[{code:-404,data:{v_voucher:'challenge'}},200],[{code:-500,message:'temporary'},200],[{},429],[{},503]]){
  const response=await readSourcePage(request(),{policy,fetcher:async()=>Response.json(body,{status})}),result=await response.json();
  assert.equal(response.status,502);assert.equal(result.retryable,true);assert.notEqual(result.code,'SOURCE_NOT_FOUND');
 }
});
test('rules prefer part titles, use aliases, leave ambiguous matches unclassified and reject ordinary videos',()=>{
 const tracks=[{id:'a',title:'Song Alpha',aliases:[]},{id:'b',title:'Song Beta',aliases:['別名曲']},{id:'c',title:'Duplicate',aliases:[]},{id:'d',title:'Duplicate',aliases:[]}];
 const plan=planSourceImport(tracks,{title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'別名曲'},{page:2,part:'Duplicate'}]});
 assert.equal(plan[0].trackId,null);assert.equal(plan[0].reason,'conflicting-song');assert.equal(plan[1].trackId,null);
 assert.equal(planSourceImport(tracks,{title:'普通视频',parts:[{page:1,part:'Song Alpha'}]}).length,0);
 assert.equal(planSourceImport(tracks,{title:'Unknown',tags:['カラオケ'],parts:[{page:1,part:'unknown'}]})[0].trackId,null);
});
test('task page presents progress, resource actions, entry forms, review and schedules in order',()=>{
 const source=fs.readFileSync('src/app/tasks/resource-search.js','utf8');
 const sections=['data-resource-job-host','id="task-resources"','${admin()}','${sourceImportPanel()}','${importReviewPanel()}','${scheduledTasksPanel()}'];
 let previous=-1;for(const section of sections){const at=source.indexOf(section);assert(at>previous,section);previous=at;}
 const context=vm.createContext({});vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);
 assert.match(context.sourceImportPanel(),/支持视频、UP 主、合集和收藏夹/);assert.doesNotMatch(context.sourceImportPanel(),/sourceImportKind/);
});

test('bulk video reading retrieves source tags and preserves page metadata',async()=>{
 const calls=[];
 const response=await readCollection(new Request('http://localhost/api/bilibili-collection?bulk=1&url=https://www.bilibili.com/video/'+bvid+'/'),async url=>{
  calls.push(url);return Response.json({code:0,data:url.includes('/tags?')?[{tag_name:'ニコカラ'}]:{bvid,title:'Song',owner:{mid:123,name:'UP'},pages:[{page:1,part:'Song',duration:120}]}});
 },{policy});
 const item=(await response.json()).item;assert.equal(response.status,200);assert.deepEqual(item.tags,['ニコカラ']);assert.equal(item.parts[0].duration,120);assert.equal(calls.length,2);
});

test('merged source UI submits once to the server queue and never imports resources in the browser',async()=>{
 let submissions=0,release;const pending=new Promise(r=>release=r);
 const elements={sourceImportStart:{},sourceImportKind:{value:'video'},sourceImportInput:{value:'https://www.bilibili.com/video/BV1fpv6BaEHD/'},sourceImportStatus:{},importReviewRefresh:{},importReviewResults:null};
 const context=vm.createContext({document:{querySelector:()=>null,getElementById:id=>elements[id]},cloud:{startResourceImport:async source=>{submissions++;assert.equal(source.kind,undefined);await pending;return{id:'queued'};}},localStorage:{getItem:()=>null,setItem(){}},editMode:false,hasUnsavedEditChanges:()=>false,adminSession:null,observedResourceJobIds:new Set(),pollResourceSearch:async()=>{},fetch(){throw Error('Browser must not read upstream videos');}});
 vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);context.bindSourceImport();
 const first=elements.sourceImportStart.onclick();await elements.sourceImportStart.onclick();assert.equal(submissions,1);assert.equal(elements.sourceImportStart.disabled,true);
 release();await first;assert.equal(elements.sourceImportStart.disabled,false);assert.match(elements.sourceImportStatus.textContent,/关闭网页后仍会继续/);
 assert.doesNotMatch(fs.readFileSync('src/app/imports/source-import.js','utf8'),/runSourceImport|addCollectionResource|sourceImportStop/);
});

test('review version selector renders one singer once, retains multi-version choice and no manual refresh button',()=>{
 const context=vm.createContext({esc:String});vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);
 const single=context.importReviewVersionOptions([{id:'v1',displayName:'Ado'}]);assert.equal((single.match(/<option/g)||[]).length,1);assert.match(single,/value="v1"/);
 const multiple=context.importReviewVersionOptions([{id:'v1',displayName:'Ado'},{id:'v2',displayName:'Other'}]);assert.equal((multiple.match(/<option/g)||[]).length,3);assert.match(context.importReviewVersionOptions([]),/待确认演唱者/);assert.doesNotMatch(context.importReviewPanel(),/importReviewRefresh/);
});

test('vocal-only page titles use the main video title and Bandori resources match the existing song',()=>{
 const item={bvid:'BV1Yeam6TEFT',title:"【 カラオケ 】【Poppin'Party】前へススメ！ BanG_Dream! （On Vocal & Off Vocal)",parts:[{page:1,part:'On Vocal'},{page:2,part:'Off Vocal'}]};assert.equal(sourceCandidateQuery(item,item.parts[0]),item.title);const plan=planSourceImport([{id:'a',title:'前へススメ！',aliases:[]}],item,[{trackId:'a',displayName:"Poppin'Party"}]);assert.deepEqual(plan.map(p=>p.trackId),['a','a']);
});

test('forced review refresh is retried when it overlaps an existing poll and candidate searches are cached',async()=>{
 let release,calls=0,scans=0;const pending=new Promise(r=>release=r),elements={importReviewResults:{dataset:{},innerHTML:''},importReviewCount:{},importReviewPagination:{},importReviewStatus:{}};
 const context=vm.createContext({tracks:[],document:{getElementById:id=>elements[id],querySelectorAll:()=>[]},cloud:{getImportReviews:async()=>{calls++;return calls===1?pending:{items:[],total:0,page:1};}},collectionSearchCandidates:()=>{scans++;return[];}});vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);
 const first=context.refreshImportReviews(true);await context.refreshImportReviews(true);release({items:[],total:0,page:1});await first;await new Promise(r=>setTimeout(r,0));assert.equal(calls,2);context.cachedImportReviewCandidates('query');context.cachedImportReviewCandidates('query');assert.equal(scans,1);
});

for(const action of ['match','unclassified'])test(action+' saves only the processed review and preserves remaining selections after reordering',async()=>{
 const rows=Array.from({length:4},(_,i)=>({id:'review-'+i,payload:{item:{title:'Song '+i,bvid},part:{page:1,part:'Song '+i}}}));
 let pending=rows.slice(),scans=0;const saved=[],panel={},elements={importReviewCount:{},importReviewPagination:{},importReviewStatus:{}};
 const results={dataset:{},children:[],closest:()=>panel,querySelectorAll:()=>results.children,
  insertBefore(node,before){node.remove();const position=before?this.children.indexOf(before):this.children.length;this.children.splice(position,0,node);},
  set innerHTML(value){this.children=[];}};
 elements.importReviewResults=results;
 function article(html){
  const holder={innerHTML:'',querySelectorAll:()=>[]},input={value:''},unclassified={},ignore={},select={disabled:false};
  const node={dataset:{importReview:html.match(/data-import-review="([^"]+)"/)[1]},holder,input,select,
   querySelector:s=>s==='[data-review-candidates]'?holder:s==='[data-review-query]'?input:s==='[data-review-unclassified]'?unclassified:ignore,
   querySelectorAll:()=>[input,select,unclassified,ignore],setAttribute(){},removeAttribute(){},
   remove(){const index=results.children.indexOf(this);if(index>=0)results.children.splice(index,1);},
   replaceWith(replacement){results.children.splice(results.children.indexOf(this),1,replacement);}};
  return node;
 }
 const context=vm.createContext({tracks:[],versionsByTrack:new Map(),esc:String,formatDuration:()=>'',editMode:false,hasUnsavedEditChanges:()=>false,adminSession:null,
  collectionSearchCandidates:()=>{scans++;return[];},
  cloud:{getImportReviews:async()=>({items:pending.slice(0,3),total:pending.length}),resolveImportReview:async input=>{saved.push(input);pending=pending.filter(row=>row.id!==input.id);return{added:1};}},
  document:{getElementById:id=>elements[id],querySelectorAll:()=>[],createElement:()=>({content:{},set innerHTML(html){this.content.firstElementChild=article(html);}})}});
 vm.runInContext(fs.readFileSync('src/app/imports/source-import.js','utf8'),context);
 // Supply a matching candidate for the first row to exercise its real confirm handler.
 if(action==='match'){
  context.tracks=[{id:'song',title:'Song',aliases:[]}];
  context.collectionCandidateAllowed=()=>true;
  context.collectionSearchCandidates=query=>{scans++;return query==='Song 0'?[{track:context.tracks[0],kind:'匹配'}]:[];};
  const create=context.document.createElement;
  context.document.createElement=type=>{
   if(type==='button')return{};
   const template=create();const descriptor=Object.getOwnPropertyDescriptor(template,'innerHTML');
   Object.defineProperty(template,'innerHTML',{set(html){descriptor.set.call(this,html);const holder=this.content.firstElementChild.holder;
    const match={parentElement:{querySelector:()=>({value:'version'})},dataset:{reviewMatch:'song'}};
    holder.append=()=>{};holder.querySelectorAll=s=>s==='[data-review-match]'?[match]:[];holder.match=match;}});
   return template;
  };
 }
 await context.refreshImportReviews(true);
 const remaining=results.children[1];remaining.input.value='my search';remaining.select.value='chosen-version';remaining.select.disabled=true;
 if(action==='match')results.children[0].holder.match.onclick();
 else results.children[0].querySelector('[data-review-unclassified]').onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(saved[0].action,action);assert.equal(saved[0].id,'review-0');
 assert.equal(scans,4,'only the newly revealed row searches candidates');
 assert.equal(results.children[0],remaining);assert.equal(remaining.input.value,'my search');assert.equal(remaining.select.value,'chosen-version');assert.equal(remaining.select.disabled,true);
 // Retained handlers must still target the correct review even though its index moved.
 remaining.querySelector('[data-review-ignore]').onclick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(saved[1].id,'review-1');assert.equal(results.children.length,2);
});

test('blocked UP listing uses public playback pagination and survives a new reader',async()=>{
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push({url,headers:options.headers});const path=new URL(url).pathname;
  if(path==='/x/web-interface/nav')return Response.json({code:-101,data:{wbi_img:{img_url:'https://x/'+'a'.repeat(32)+'.png',sub_url:'https://x/'+'b'.repeat(32)+'.png'}}});
  if(path==='/x/space/wbi/arc/search')return new Response('blocked',{status:412});
  assert.equal(path,'/x/v2/medialist/resource/list');
  const next=new URL(url).searchParams.get('oid');
  if(next==='31')return Response.json({code:0,data:{media_list:null,total_count:99,has_more:false}});
  return Response.json({code:0,data:{media_list:Array.from({length:next?1:30},(_,i)=>({bv_id:'BV'+String(next?31:i+1).padStart(10,'0'),title:'video '+i,id:next?31:i+1,upper:{mid:123,name:'UP'},duration:120,pubtime:100})),total_count:31,has_more:true}});
 };
 const read=async(page,after,reader=fetcher)=>{
  const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?'+new URLSearchParams({kind:'uploader',input:'123',page,...(after?{after}:{})})),{policy,fetcher:reader});
  assert.equal(response.status,200);return response.json();
 };
 const first=await read(1);assert.equal(first.finished,false);assert.equal(first.nextSourceCursor,'30');assert.equal(first.items.length,30);
 const second=await read(2,first.nextSourceCursor,url=>fetcher(url,{headers:{}}));
 assert.equal(second.finished,false);assert.equal(second.total,null);assert.equal(second.items.length,1);assert.deepEqual(JSON.parse(second.items[0].sourceSignature),['video 0','02:00',null,null,100]);
 assert.equal(calls.filter(c=>c.url.includes('/wbi/')).length,1);
 const final=await read(3,'31');assert.equal(final.finished,true);assert.equal(final.items.length,0);
 const cached=await read(2,'30');assert.equal(cached.finished,false);assert.equal(calls.filter(c=>c.url.includes('/wbi/')).length,1);
 assert.match(calls[0].headers.Referer,/space.bilibili.com\/123/);
 // An old job on page 2 without a saved cursor replays page 1, not page 1 as page 2.
 const legacy=await read(2);assert.equal(legacy.items.length,1);assert.equal(calls.at(-1).url.includes('oid=30'),true);
});

for(const failure of ['owner','malformed','duplicate','repeated','rejected'])test('UP fallback rejects '+failure+' instead of silently finishing',async()=>{
 const fetcher=async url=>{
  if(new URL(url).pathname==='/x/web-interface/nav')return Response.json({code:-352,message:'verification'});
  if(failure==='rejected')return new Response('blocked',{status:412});
  const row={bv_id:bvid,id:failure==='repeated'?30:31,upper:{mid:failure==='owner'?456:123},duration:120};
  return Response.json({code:0,data:{media_list:failure==='malformed'?null:failure==='duplicate'?[row,row]:[row],total_count:31,has_more:true}});
 };
 const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123&page=2&after=30'),{policy,fetcher});
 assert.equal(response.status,502);const body=await response.json();assert.equal(body.retryable,true);assert(!body.items);
});

test('UP ordinary upstream errors and cancellation do not trigger alternate requests',async()=>{
 let calls=0;
 const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123'),{policy,fetcher:async()=>{calls++;return new Response('down',{status:503});}});
 assert.equal(response.status,502);assert.equal(calls,1);
 const controller=new AbortController();
 await assert.rejects(readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123',{signal:controller.signal}),{policy,fetcher:async()=>{controller.abort();throw Error('cancelled');}}),{name:'AbortError'});
 for(const query of ['page=1&after=30','page=2&after=bad','page=2&after=0']){
  const invalid=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123&'+query),{policy,fetcher:()=>{throw Error('invalid cursor must not fetch');}});assert.equal(invalid.status,400);
 }
});

test('UP short public pages include verified collaborations and stop only at explicit end',async()=>{
 const calls=[];
 const fetcher=async url=>{
  const u=new URL(url);calls.push(u);
  if(u.pathname==='/x/web-interface/nav')return Response.json({code:-352});
  if(u.pathname==='/x/web-interface/view')return Response.json({code:0,data:{staff:[{mid:123}]}});
  const after=u.searchParams.get('oid');
  const ids=after==='8'?[9,10]:after==='10'?[]:[1,2,3,4,5,6,7,8];
  return Response.json({code:0,data:{media_list:ids.length?ids.map(id=>({bv_id:'BV'+String(id).padStart(10,'0'),id,upper:{mid:id===1?456:123},title:'Video',duration:120,pubtime:100})):null,total_count:after?35:38,has_more:ids.length>0}});
 };
 for(const [page,after,count,finished] of [[1,null,8,false],[2,'8',2,false],[3,'10',0,true]]){
  const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?'+new URLSearchParams({kind:'uploader',input:'123',page,...(after?{after}:{})})),{policy,fetcher});
  assert.equal(response.status,200);const body=await response.json();assert.equal(body.items.length,count);assert.equal(body.finished,finished);assert.equal(body.total,null);
 }
 assert.equal(calls.filter(u=>u.pathname==='/x/web-interface/view').length,1);
});

test('UP empty end is explicit; missing lists and verification failures remain errors',async()=>{
 for(const data of [{has_more:false},{media_list:null,has_more:true},{media_list:[],has_more:true}]){
  const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123&page=2&after=8'),{policy,fetcher:async()=>Response.json({code:0,data})});assert.equal(response.status,502);
 }
 const response=await readSourcePage(new Request('http://localhost/api/bilibili-source?kind=uploader&input=123'),{policy,fetcher:async url=>Response.json(new URL(url).pathname==='/x/web-interface/nav'?{code:-352}:{code:0,data:{media_list:null,has_more:false,total_count:38}})});
 assert.equal(response.status,200);const body=await response.json();assert.equal(body.total,0);assert.equal(body.finished,true);
});
