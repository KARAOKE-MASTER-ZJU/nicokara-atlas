import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {enforceResourceStatus,resourceCheckEligible,resourceUnavailable} from './resource-status.mjs';
import {applyResourceInspection} from './resource-check.mjs';
import {vocalEligible} from '../vocal/vocal-jobs.mjs';
const checked='2026-10-11T08:00:00.000Z';

test('browser and server allow private rechecks without treating private resources as playable',()=>{
 const ctx=vm.createContext({currentUser:'',versions:[],});vm.runInContext(readFileSync('src/app/core/view.js','utf8'),ctx);
 const cases=[
  [undefined,false],[null,false],[{tagIds:[]},true],
  [{available:false},false],[{tagIds:['resource-unavailable']},false],[{resourceCheck:{status:'unavailable'}},false],
  [{available:false,resourceCheck:{reasonCode:'owner_only'}},true],
  [{tagIds:['resource-unavailable'],resourceCheck:{reasonCode:'owner_only'}},true],
  [{resourceCheck:{status:'unavailable',reasonCode:'owner_only'}},true],
  [{available:false,resourceCheck:{reasonCode:'deleted'}},false]
 ];
 for(const [video,expected] of cases){assert.equal(resourceCheckEligible(video),expected);assert.equal(ctx.resourceCheckEligible(video),expected);}
 const privateVideo=cases[6][0];assert.equal(resourceUnavailable(privateVideo),true);assert.equal(ctx.selectPreferredResource([privateVideo]),undefined);
});
test('unavailable resources remove vocal labels, retain other labels and first detection time',()=>{
 const data={tags:[{id:'resource-unavailable',category:'人声'}],videos:[{id:'v',available:false,tagIds:['on','off','vocal-unmarked','vocal-pending-confirmation','custom'],resourceCheck:{checkedAt:checked}}]};
 enforceResourceStatus(data,'2026-10-12T08:00:00.000Z');
 assert.deepEqual(data.videos[0].tagIds,['custom','resource-unavailable']);assert.equal(data.videos[0].resourceCheck.unavailableAt,checked);assert.equal(data.tags[0].category,'资源状态');
 enforceResourceStatus(data,'2026-10-13T08:00:00.000Z');assert.equal(data.videos[0].resourceCheck.unavailableAt,checked);
 assert.equal(vocalEligible({tagIds:['resource-unavailable','vocal-unmarked']}),false);
});
test('checks preserve first unavailable time and recovery removes unavailable state',()=>{
 const data={tags:[],videos:[{id:'v',url:'u',tagIds:['on']}]},item={resources:[{videoId:'v',url:'u',page:1}]};
 applyResourceInspection(data,item,{available:false,reason:'Missing'},checked);assert.deepEqual(data.videos[0].tagIds,['resource-unavailable']);
 applyResourceInspection(data,item,{available:false,reason:'Missing'},'2026-10-12T08:00:00.000Z');assert.equal(data.videos[0].resourceCheck.unavailableAt,checked);
 applyResourceInspection(data,item,{available:true,pages:[{page:1,cid:1}]});assert.equal(data.videos[0].available,true);assert.equal(data.videos[0].resourceCheck.unavailableAt,undefined);assert.deepEqual(data.videos[0].tagIds,[]);
});
test('owner-only resources retain their reason and show the specific status in browsing and editing',()=>{
 const data={tags:[],videos:[{id:'v',title:'Private video',url:'https://example.com',available:false,tagIds:['on'],resourceCheck:{checkedAt:checked,reasonCode:'owner_only',upstreamCode:62012,reason:'UP 主设置为仅自己可见'}}]};
 enforceResourceStatus(data);
 assert.equal(data.videos[0].resourceCheck.reasonCode,'owner_only');assert.equal(data.videos[0].resourceCheck.upstreamCode,62012);
 const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:()=>''},esc:String,tag:id=>({name:id}),editMode:false,selected:[],video:data.videos[0]});
 vm.runInContext(readFileSync('src/app/core/view.js','utf8'),ctx);
 for(const edit of [false,true]){
  ctx.editMode=edit;const html=vm.runInContext('videoRow(video)',ctx);
  assert.equal((html.match(/>仅 UP 主自己可见</g)||[]).length,1);
  assert(html.includes('title="仅 UP 主自己可见"'));assert(html.includes('aria-disabled="true"'));
  assert(!html.includes('href='));assert(!html.includes('>资源不可用<'));
 }
});
test('unavailable UI replaces vocal with independent status, keeps detection time and noninteractive tags',()=>{
 const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:()=>''},esc:String,tag:id=>({name:({on:'On Vocal',off:'Off Vocal'})[id]||id}),editMode:false,selected:[]});
 vm.runInContext(readFileSync('src/app/core/view.js','utf8'),ctx);ctx.video={id:'v',title:'Video',url:'https://example.com',available:false,tagIds:['on','off','resource-unavailable'],resourceCheck:{checkedAt:checked}};
 for(const edit of [false,true]){ctx.editMode=edit;const html=vm.runInContext('videoRow(video)',ctx);assert.ok(html.includes('video-resource-status'));assert.ok(html.includes('失效检测'));assert.ok(!html.includes('On Vocal'));assert.ok(!html.includes('Off Vocal'));assert.ok(!html.includes('data-filter-tag'));assert.equal((html.match(/>资源不可用</g)||[]).length,1);}
 assert.equal(vm.runInContext("selectPreferredResource([video,{id:'usable',tagIds:['off']}]).id",ctx),'usable');
});
