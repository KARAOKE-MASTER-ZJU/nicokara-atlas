import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('src/app/tasks/tools.js','utf8');
test('closing waits for server deletion and failures do not locally hide the task',async()=>{
 const stored=new Map();let fail=true;
 const ctx=vm.createContext({adminSession:null,localStorage:{getItem:k=>stored.get(k)||null,setItem:(k,v)=>stored.set(k,v)},cloud:{deleteFinishedTasks:async()=>{if(fail)throw Error('offline');}}});
 vm.runInContext(source,ctx);
 await assert.rejects(vm.runInContext("dismissFinishedTask('vocal','old')",ctx),/offline/);
 assert.equal(stored.size,0);fail=false;
 await vm.runInContext("dismissFinishedTask('vocal','old')",ctx);
 assert.deepEqual(JSON.parse(stored.get('atlas-dismissed-tasks-vocal')),['old']);
});
test('legacy closed IDs migrate to server and failed migrations retry before polling',async()=>{
 const stored=new Map([['atlas-dismissed-tasks-resource','["old"]'],['atlas-dismissed-resource-job-v2','legacy']]);let attempts=0,fail=true;const calls=[];
 const ctx=vm.createContext({currentUser:{},adminSession:null,localStorage:{getItem:k=>stored.get(k)||null},cloud:{deleteFinishedTasks:async(kind,ids)=>{attempts++;if(fail)throw Error('offline');calls.push({kind,ids:[...ids]});}}});
 vm.runInContext(source,ctx);
 await assert.rejects(vm.runInContext("syncDismissedTasks('resource')",ctx),/offline/);fail=false;
 await vm.runInContext("syncDismissedTasks('resource');",ctx);await vm.runInContext("syncDismissedTasks('resource');",ctx);
 assert.equal(attempts,2);assert.equal(calls[0].kind,'resource');assert.deepEqual(calls[0].ids,['old','legacy']);
});
