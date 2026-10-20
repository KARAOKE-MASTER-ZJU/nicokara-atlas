import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../../src/app/tasks/task-progress.js',import.meta.url),'utf8')+await readFile(new URL('../../src/app/tasks/vocal-jobs.js',import.meta.url),'utf8');

test('task Vocal action submits selected resources without forcing relabeling',async()=>{
 const page=await readFile(new URL('../../src/app/tasks/resource-search.js',import.meta.url),'utf8');
 const binding=page.split('\n').find(line=>line.includes("document.querySelector('[data-task-vocal]').onclick="));
 const button={};let submitted;
 const context=vm.createContext({document:{querySelector:()=>button},taskSelectedVideoIds:()=>['unmarked','on','off'],startSelectedVocalJob:(ids,relabel=false)=>{submitted={ids,relabel};}});
 vm.runInContext(binding,context);button.onclick();
 assert.deepEqual(submitted,{ids:['unmarked','on','off'],relabel:false});
});
test('unsaved edits block submission, duplicate clicks do not submit twice',async()=>{
 let unsaved=true,submits=0,release;const pending=new Promise(r=>release=r);
 const context=vm.createContext({page:'library',document:{querySelector:()=>null},batchSelectedVideoIds:new Set(['a']),batchSelectedTrackIds:new Set(),adminSession:null,hasUnsavedEditChanges:()=>unsaved,showEditNotice(){},render(){assert.fail('submission must preserve the current page');},cloud:{startVocalJob:async()=>{submits++;await pending;return{id:'j',total:1};}}});
 vm.runInContext(source,context);await vm.runInContext('startSelectedVocalJob()',context);assert.equal(submits,0);
 unsaved=false;const first=vm.runInContext('startSelectedVocalJob()',context);await vm.runInContext('startSelectedVocalJob()',context);assert.equal(submits,1);
 release();await first;assert.equal(context.page,'library');assert.equal(context.batchSelectedVideoIds.size,0);
});
test('progress card renders results and escapes video titles',()=>{
 const host={innerHTML:'',querySelectorAll:()=>[]};
 const context=vm.createContext({document:{querySelector:()=>host},esc:s=>String(s).replaceAll('<','&lt;')});vm.runInContext(source,context);
 vm.runInContext(`vocalJobs=[{id:'j',status:'running',total:10,completed:4,labeled:3,review_count:1,failed:0,skipped:0,current_title:'<unsafe>',current_phase:'inference',current_duration:100,current_seconds:20,estimated_seconds:180}];displayVocalProgress()`,context);
 assert.match(host.innerHTML,/4 \/ 10/);assert.match(host.innerHTML,/待确认/);assert.match(host.innerHTML,/3 分钟/);assert.match(host.innerHTML,/&lt;unsafe>/);assert.doesNotMatch(host.innerHTML,/<unsafe>/);
 assert.match(host.innerHTML,/已检测 20 \/ 100 秒/);
});
test('Vocal progress precedes review and labeling is available in tasks',async()=>{
 const page=await readFile(new URL('../../src/app/tasks/resource-search.js',import.meta.url),'utf8');assert.match(page,/\$\{vocalProgressPanel\(\)\}[\s\S]*\$\{importReviewPanel\(\)\}/);
 const tools=await readFile(new URL('../../src/app/tasks/tools.js',import.meta.url),'utf8');assert.doesNotMatch(tools,/originalButton|data-label-vocal|data-check-resources/);assert.match(page,/data-task-vocal/);
});
