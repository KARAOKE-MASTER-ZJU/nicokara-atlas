import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

test('accepted search releases submission while progress is still pending and preserves navigation',async()=>{
 let release,notices=[];const pending=new Promise(resolve=>release=resolve);
 const context=vm.createContext({page:'library',localStorage:{getItem:()=>''},document:{},adminSession:null,batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set(),hasUnsavedEditChanges:()=>false,showEditNotice:message=>notices.push(message),cloud:{startResourceSearch:async()=>({id:'new',status:'queued'})}});
 vm.runInContext(await readFile(new URL('../../src/app/tasks/tools.js',import.meta.url),'utf8'),context);
 context.pending=pending;
 vm.runInContext('displayResourceSearchProgress=()=>{};pollResourceSearch=()=>pending;',context);
 await vm.runInContext("researchSelectedTracks(['a'])",context);
 assert.equal(vm.runInContext('resourceSearchSubmitting',context),false);
 assert.equal(context.page,'library');assert.equal(notices.length,1);
 release();
});

test('active job allows another submission, displays queue only on search page and prevents duplicate clicks',async()=>{
 const button={},host={append(panel){panel.parentElement=this;}},panels=new Map();
 let release,submissions=0,renderCount=0;
 const pending=new Promise(resolve=>release=resolve);
 const active={id:'current',status:'running',track_ids:['a'],completed:0,added:0,failures:[],queued_jobs:[{id:'waiting',track_ids:['b']}]};
 const document={
  getElementById:id=>panels.get(id),
  querySelector:selector=>selector==='[data-resource-start]'?button:selector==='[data-resource-job-host]'?host:null,
  createElement(){const strong={};const panel={innerHTML:'',querySelector:selector=>selector==='strong'?strong:null,querySelectorAll:()=>[],remove(){panels.delete(this.id);}};Object.defineProperty(panel,'id',{set(id){this._id=id;panels.set(id,this);},get(){return this._id;}});return panel;}
 };
 const context=vm.createContext({vocalTime:()=>"30 秒",document,page:'resource-search',localStorage:{getItem(){return '';},setItem(){}},esc:String,resourceSearchSelection:new Set(['b']),hasUnsavedEditChanges:()=>false,showEditNotice(){},adminSession:null,batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set(),render(){renderCount++;},cloud:{getResourceSearch:async()=>active,startResourceSearch:async()=>{submissions++;await pending;return{id:'new',status:'queued'};}}});
 vm.runInContext(await readFile(new URL('../../src/app/tasks/tools.js',import.meta.url),'utf8'),context);
 vm.runInContext('resourceSearchJob='+JSON.stringify(active)+';displayResourceSearchProgress()',context);
 assert.equal(button.disabled,false);assert.equal(button.textContent,'加入队列');
 assert.match(panels.get('resourceSearchProgress').innerHTML,/取消排队/);
 vm.runInContext("page='library';displayResourceSearchProgress()",context);
 assert.equal(panels.size,0);
 vm.runInContext("page='resource-search'",context);
 const first=vm.runInContext("researchSelectedTracks(['b'])",context);
 assert.equal(button.disabled,true);assert.equal(button.textContent,'正在提交…');
 await vm.runInContext("researchSelectedTracks(['b'])",context);
 assert.equal(submissions,1);
 release();await first;
 assert.equal(renderCount,0);assert.equal(context.resourceSearchSelection.size,1);
 assert.equal(button.textContent,'加入队列');assert.equal(button.disabled,false);
});

test('search progress changes never pull or apply the remote library',async()=>{
 let progressUpdates=0,libraryPulls=0,cacheWrites=0;
 const context=vm.createContext({localStorage:{getItem:()=>''},cloud:{getResourceSearch:async()=>context.job},librarySync:{initialize(){libraryPulls++;}},libraryStorage:{setItem(){cacheWrites++;}}});
 vm.runInContext(await readFile(new URL('../../src/app/tasks/tools.js',import.meta.url),'utf8'),context);
 context.recordProgress=()=>{progressUpdates++;};
 vm.runInContext('displayResourceSearchProgress=recordProgress',context);
 context.job={id:'job',completed:1,added:0,failures:[],status:'running'};
 await vm.runInContext('pollResourceSearch()',context);
 context.job.completed=2;context.job.added=1;
 await vm.runInContext('pollResourceSearch()',context);
 context.job.status='completed';
 await vm.runInContext('pollResourceSearch()',context);
 assert.equal(progressUpdates,3);
 assert.equal(libraryPulls,0);assert.equal(cacheWrites,0);
});

test('completed failures retain a retry option after reload and retry only failed IDs',async()=>{
 const handlers=new Map(),panels=new Map(),writes=[];
 const host={append(panel){panel.parentElement=this;}};
 const job={id:'finished',status:'completed',track_ids:['ok','failed-a','failed-b'],completed:3,added:1,failures:[{trackId:'failed-a'},{trackId:'failed-b'},{trackId:'failed-a'}]};
 const retry={addEventListener(event,handler){handlers.set('retry',handler);}};
 const close={addEventListener(event,handler){handlers.set('close',handler);}};
 const document={
  getElementById:id=>panels.get(id),querySelector:selector=>selector==='[data-resource-job-host]'?host:null,
  createElement(){const panel={innerHTML:'',querySelector:selector=>selector==='[data-retry-resource-job]'?retry:selector==='[data-close-resource-job]'?close:null,querySelectorAll:()=>[],remove(){panels.delete(this.id);}};Object.defineProperty(panel,'id',{set(id){this._id=id;panels.set(id,this);},get(){return this._id;}});return panel;}
 };
 const context=vm.createContext({document,page:'resource-search',localStorage:{getItem:()=>'',setItem:(...args)=>writes.push(args)},esc:String,adminSession:null,cloud:{deleteFinishedTasks:async()=>({success:true})},resourceSearchSelection:new Set(),resourceSearchSubmitting:false});
 vm.runInContext(await readFile(new URL('../../src/app/tasks/tools.js',import.meta.url),'utf8'),context);
 context.job=job;
 vm.runInContext('resourceSearchJob=job;displayResourceSearchProgress()',context);
 assert.match(panels.get('resourceSearchProgress').innerHTML,/data-retry-resource-job[^>]*>重试/);
 assert.ok(!panels.get('resourceSearchProgress').innerHTML.includes('data-refresh-job-library'));
 assert.match(panels.get('resourceSearchProgress').innerHTML,/resource-completed-actions/);
 assert.equal(writes.length,0);
 let submitted;context.capture=ids=>{submitted=Array.from(ids);};
 vm.runInContext('researchSelectedTracks=capture',context);
 handlers.get('retry')();assert.deepEqual(submitted,['failed-a','failed-b']);
 vm.runInContext('resourceSearchSubmitting=true;displayResourceSearchProgress()',context);
 assert.equal(retry.disabled,true);
 await handlers.get('close')({currentTarget:close});assert.equal(panels.size,0);assert.equal(writes.length,1);
 vm.runInContext('displayResourceSearchProgress()',context);assert.equal(panels.size,0);
});
test('dismissed tasks persist across new tasks and reload without forgetting older IDs',async()=>{const source=(await readFile('src/app/tasks/tools.js','utf8')).split('const dismissedTaskMemory=new Map();')[1];const store=new Map([['atlas-dismissed-resource-job-v2','legacy']]);const context=()=>vm.createContext({adminSession:null,cloud:{deleteFinishedTasks:async()=>({success:true})},localStorage:{getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value)}});const c=context();vm.runInContext('const dismissedTaskMemory=new Map();'+source,c);await vm.runInContext("(async()=>{await dismissFinishedTask('resource','old');await dismissFinishedTask('resource','new');for(let i=0;i<250;i++)await dismissFinishedTask('vocal','task-'+i)})()",c);assert.ok(vm.runInContext("dismissedTaskIds('resource').includes('old')&&dismissedTaskIds('resource').includes('legacy')",c));const reload=context();vm.runInContext('const dismissedTaskMemory=new Map();'+source,reload);assert.ok(vm.runInContext("dismissedTaskIds('resource').includes('old')&&dismissedTaskIds('resource').includes('new')&&dismissedTaskIds('vocal').includes('task-0')",reload));});
