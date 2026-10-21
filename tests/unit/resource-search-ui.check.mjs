import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const view=fs.readFileSync('src/app/core/view.js','utf8');
const searchHelpers=view;
test('search module selects filtered songs without entering edit mode',()=>{
 const context=vm.createContext({tracks:[{id:'one',title:'Song',aliases:[]},{id:'two',title:'Other',aliases:[]}],versionsByTrack:new Map(),norm:s=>s.toLowerCase(),esc:s=>String(s),resourceSearchJob:null,tags:[],vocalProgressPanel:()=>'',resourceCheckProgressPanel:()=>'',importReviewPanel:()=>'',scheduledTasksPanel:()=>'',admin:()=>'',sourceImportPanel:()=>''});
 vm.runInContext(searchHelpers,context);
 vm.runInContext('var resourceSearchSubmitting=false;function singerDisplay(){return {full:"",short:""};}function collectionImportPanel(){return "";}',context);
 vm.runInContext(fs.readFileSync('src/app/tasks/manual-resource-import.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),context);
 assert.ok(vm.runInContext('resourceSearchPage()',context).includes('data-resource-start disabled'));
 vm.runInContext("resourceSearchQuery='Song';resourceSearchMatches().forEach(t=>resourceSearchSelection.add(t.id));",context);
 const page=vm.runInContext('resourceSearchPage()',context);
 assert.ok(page.includes('已选 1 首'));assert.ok(page.includes('data-resource-track="one"'));assert.ok(!page.includes('data-resource-track="two"'));
 assert.ok(!page.includes('data-resource-start disabled'));
});
test('navigation has requested order and editor no longer starts searches',()=>{
 const view=fs.readFileSync('src/app/core/view.js','utf8'),nav=view.slice(view.indexOf('<nav '),view.indexOf('</nav>'));
 const labels=['>曲库<','>收藏<','>任务<',"'编辑'",'>备份<',"'登录'"];
 let previous=-1;for(const label of labels){const index=nav.indexOf(label);assert.ok(index>previous,label);previous=index;}
 assert.ok(!fs.readFileSync('src/app/tasks/tools.js','utf8').includes('data-batch-research>'));
});
test('resource lookup filters song and singer tags and preserves selections',()=>{
 const ctx=vm.createContext({tracks:[{id:'a',title:'Song',aliases:[],tagIds:['project']},{id:'b',title:'Other',aliases:[],tagIds:['project']}],tags:[{id:'project',scope:'track'},{id:'singer',scope:'songVersion'},{id:'off',scope:'video'}],versionsByTrack:new Map([['a',[{id:'va',displayName:'Band',tagIds:['singer']}]],['b',[{id:'vb',displayName:'Other',tagIds:[]}]]]),videosByVersion:new Map([['va',[{tagIds:['off']}]],['vb',[]]]),norm:s=>s.toLowerCase()});
 vm.runInContext(searchHelpers,ctx);
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),ctx);
 vm.runInContext("resourceSearchTags.add('project');resourceSearchTags.add('singer');resourceSearchTags.add('off');resourceSearchSelection.add('b')",ctx);
 assert.equal(vm.runInContext('resourceSearchMatches().map(t=>t.id).join()',ctx),'a');
 vm.runInContext('resourceSearchTags.clear()',ctx);
 assert.equal(vm.runInContext('resourceSearchMatches().length',ctx),2);
 assert.equal(vm.runInContext("resourceSearchSelection.has('b')",ctx),true);
});
test('cancelled jobs hide progress and re-enable starting a search',()=>{
 let removed=0;const start={disabled:true,textContent:''};
 const ctx=vm.createContext({document:{getElementById:()=>({remove(){removed++;}}),querySelector:()=>start},resourceSearchSelection:new Set(['one'])});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),ctx);
 vm.runInContext("resourceSearchJob={status:'cancelled'};displayResourceSearchProgress();displayResourceSearchProgress();",ctx);
 assert.equal(removed,2);assert.equal(start.disabled,false);assert.equal(start.textContent,'查找资源');
});
test('completed job retry targets only failures and closing survives progress polling',async()=>{
 const listeners={};let removed=0,retried;
 const host={append(panel){panel.parentElement=this;}};const panel={querySelectorAll:()=>[],classList:{toggle(){}},innerHTML:'',remove(){removed++;},querySelector:selector=>({addEventListener:(event,handler)=>listeners[selector]=handler})};
 const ctx=vm.createContext({document:{getElementById:()=>panel,querySelector:s=>s==='[data-resource-job-host]'?host:null},dismissedTaskIds:()=>[],dismissFinishedTask:async()=>{},vocalTime:()=>'',localStorage:{getItem:()=>'',setItem(){}},resourceSearchSelection:new Set(),page:'resource-search',esc:String,requestEditExit(){},location:{}});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),ctx);
 vm.runInContext('dismissFinishedTask=async()=>{}',ctx);ctx.recordRetry=ids=>retried=Array.from(ids);
 vm.runInContext("researchSelectedTracks=recordRetry;resourceSearchJob={id:'j',status:'running',completed:2,added:0,track_ids:['a','b'],failures:[{trackId:'b'},{trackId:'b'}]};displayResourceSearchProgress();resourceSearchJob.status='completed';displayResourceSearchProgress();",ctx);
 assert.ok(panel.innerHTML.includes('>重试</button>'));listeners['[data-retry-resource-job]']();assert.deepEqual(retried,['b']);
 await listeners['[data-close-resource-job]']({currentTarget:{disabled:false}});vm.runInContext('displayResourceSearchProgress()',ctx);assert.equal(removed,2);
});
test('historical completion stays hidden on a new domain with no browser storage',()=>{
 let removed=0;const start={disabled:true,textContent:''};
 const ctx=vm.createContext({document:{getElementById:()=>({remove(){removed++;}}),querySelector:()=>start},localStorage:{getItem:()=>null,setItem(){}},resourceSearchSelection:new Set(['one'])});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),ctx);
 vm.runInContext("resourceSearchJob={id:'old',status:'completed'};displayResourceSearchProgress();displayResourceSearchProgress();",ctx);
 assert.equal(removed,2);assert.equal(start.disabled,false);
});

test('deleted import shows a terminal source error without automatic retry or continue controls',()=>{
 const host={append(panel){panel.parentElement=this;}},panel={innerHTML:'',querySelectorAll:()=>[],querySelector:()=>({addEventListener(){}})};
 const ctx=vm.createContext({document:{getElementById:()=>panel,querySelector:s=>s==='[data-resource-job-host]'?host:null},dismissedTaskIds:()=>[],localStorage:{getItem:()=>''},resourceSearchSelection:new Set(),page:'resource-search',esc:String});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),ctx);
 vm.runInContext("resourceSearchJob={id:'missing',status:'failed',job_type:'import',source:{kind:'season'},total:null,completed:0,added:0,failures:[{code:'SOURCE_NOT_FOUND',message:'合集不存在或已删除'}]};displayResourceSearchProgress()",ctx);
 assert.match(panel.innerHTML,/来源已失效/);assert.match(panel.innerHTML,/停止自动重试/);
 assert.match(panel.innerHTML,/data-close-resource-job/);
 assert.doesNotMatch(panel.innerHTML,/data-pause-resource-job|data-retry-resource-job|分钟后自动继续/);
});

test('invalid subscription remains removable and is visibly distinct from a temporary metadata failure',()=>{
 const ctx=vm.createContext({esc:String});
 vm.runInContext(fs.readFileSync('src/app/tasks/schedules.js','utf8'),ctx);
 vm.runInContext("scheduleLoaded=true;subscriptionsExpanded=true;scheduledTasks=[{id:'deleted',name:'订阅收藏集更新',kind:'subscription',enabled:false,last_status:'failed',last_run_at:'2026-10-20T08:00:00Z',config:{input:'https://space.bilibili.com/123/lists/456?type=season',sourceInfoError:'deleted',sourceUnavailable:{code:'SOURCE_NOT_FOUND'},sourceInfo:{title:'Collection'}}}]",ctx);
 const html=vm.runInContext('scheduleListMarkup()',ctx);
 assert.match(html,/来源已失效 · 已停止更新/);assert.match(html,/可点击旁边的“删除订阅”移除/);
 assert.doesNotMatch(html,/将在下次更新时重试/);
 assert.match(html,/data-subscription-action="run" disabled/);assert.match(html,/data-subscription-action="enable" disabled/);
 vm.runInContext("scheduleDraft={kind:'subscription',sharedTiming:true,config:{cadence:'daily',time:'05:00',weekday:1}}",ctx);
 assert.match(html,/data-schedule-action="delete" data-schedule-id="deleted"/);
 assert.doesNotMatch(vm.runInContext('scheduleFormMarkup()',ctx),/removeSubscription|收藏集列表/);
});
