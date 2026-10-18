import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {browserSourcePath} from '../helpers/browser-source.mjs';
const source=name=>fs.readFileSync(browserSourcePath(name),'utf8');

test('applying a background library snapshot updates storage and indexes without rendering',async()=>{
 const text=source('accounts');
 const body=text.slice(text.indexOf('      async applyRemote(data) {')+'      async applyRemote(data) {'.length,text.indexOf('      getToken:',text.indexOf('      async applyRemote(data) {'))).replace(/\},\s*$/,'');
 let stored,applied,notices=0;
 const context=vm.createContext({data:{tags:[],tracks:[],versions:[],videos:[]},editMode:false,window:{NicokaraBackup:{validateLibrary:x=>x}},libraryStorage:{setItem(k,v){stored=v;},flush:async()=>{},getItem:()=>stored},applyLibraryData:value=>{applied=value;},markLibraryViewUpdated:()=>notices++,render(){throw new Error('Background sync replaced the page');}});
 await vm.runInContext('(async()=>{'+body+'})()',context);
 assert.ok(applied);assert.equal(notices,1);assert.equal(JSON.parse(stored).tracks.length,0);
});

test('remote updates never create the floating view-update notice',()=>{
 let removed=0;const context=vm.createContext({document:{getElementById:()=>({remove(){removed++;}}),createElement(){throw new Error('Unexpected popup');}}});
 vm.runInContext(source('sync-ui'),context);vm.runInContext('markLibraryViewUpdated();markLibraryViewUpdated()',context);assert.equal(removed,2);
});

test('progress counters update without replacing the panel or its buttons',()=>{
 let writes=0;const metrics=[{},{},{},{}],current={},progress={},button={};
 const host={append(node){node.parentElement=this;}};
 const panel={parentElement:host,set innerHTML(value){writes++;},get innerHTML(){return '';},querySelector:s=>s==='.job-current'?current:s==='progress'?progress:null,querySelectorAll:s=>s==='.job-metrics b'?metrics:[]};
 const job={id:'job',status:'running',track_ids:['a','b'],completed:0,added:0,failures:[],current_title:'First'};
 const context=vm.createContext({job,page:'resource-search',resourceSearchSelection:new Set(),esc:String,localStorage:{getItem:()=>''},document:{getElementById:()=>panel,querySelector:s=>s==='[data-resource-job-host]'?host:s==='[data-resource-start]'?button:null}});
 vm.runInContext(source('tools'),context);
 vm.runInContext(source('vocal-jobs'),context);
 vm.runInContext('resourceSearchJob=job;displayResourceSearchProgress()',context);const before=writes;
 job.completed=1;job.added=2;job.current_title='<Second>';
 vm.runInContext('displayResourceSearchProgress()',context);
 assert.equal(writes,before);assert.equal(metrics[0].textContent,'1 / 2');assert.equal(metrics[1].textContent,'2');assert.equal(progress.value,1);assert.equal(current.textContent,'当前歌曲：<Second> · 预计剩余约 计算中');
});

test('slow progress polls do not overlap',async()=>{
 let calls=0,release;const pending=new Promise(resolve=>release=resolve);
 const context=vm.createContext({localStorage:{getItem:()=>''},cloud:{getResourceSearch:async()=>{calls++;return pending;}}});
 vm.runInContext(source('tools'),context);
 vm.runInContext('displayResourceSearchProgress=()=>{}',context);
 const first=vm.runInContext('pollResourceSearch()',context);
 await vm.runInContext('pollResourceSearch()',context);assert.equal(calls,1);
 release(null);await first;await vm.runInContext('pollResourceSearch()',context);assert.equal(calls,2);
});
