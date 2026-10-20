import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {browserSourcePath} from '../helpers/browser-source.mjs';
import fs from 'node:fs';
const source=name=>fs.readFileSync(browserSourcePath(name),'utf8');
test('task selection updates visible rows without rebuilding manual review or searching the library',()=>{
 const rows=['a','b'].map(id=>({dataset:{resourceTrack:id},checked:false,closest:()=>({classList:{toggle(name,value){assert.equal(name,'is-selected');assert.equal(value,id==='a');}}})}));
 const count={},start={};
 const c=vm.createContext({tracks:[],versionsByTrack:new Map(),resourceSearchSubmitting:false,document:{querySelectorAll:s=>s==='[data-resource-track]'?rows:[],querySelector:s=>s==='.resource-selection-bar strong'?count:s==='[data-resource-start]'?start:null}});
 vm.runInContext(source('resource-search'),c);
 vm.runInContext("resourceSearchSelection.add('a');refreshResourceSelection()",c);
 assert.equal(rows[0].checked,true);assert.equal(rows[1].checked,false);
 assert.equal(count.textContent,'已选 1 首歌曲 · 0 个资源');assert.equal(start.disabled,false);
 vm.runInContext("resourceSearchOnlySelected=true;refreshResourceSongList=()=>{globalThis.filtered=true;};refreshResourceSelection()",c);
 assert.equal(c.filtered,true);
});
test('bulk favorites send bounded chunks and retain completed items when a later chunk fails',async()=>{
  const ids=Array.from({length:1201},(_,i)=>'song-'+i),calls=[],notices=[];
  let fail=true;
  const c=vm.createContext({currentUser:'Alice',favorites:[],batchSelectedTrackIds:new Set(ids),batchSelectedVideoIds:new Set(),localStorage:{setItem(){}},document:{querySelector:()=>null},clearTimeout(){},render(){},showEditNotice:text=>notices.push(text),cloud:{configured:true,setFavoritesBatch:async(chunk,enabled)=>{calls.push([...chunk]);assert.equal(enabled,true);if(calls.length===2&&fail)throw Error('offline');}}});
  vm.runInContext(source('accounts'),c);
  await c.addBatchFavorites();assert.equal(c.favorites.length,500);assert.match(notices.at(-1),/剩余 701/);
  fail=false;await c.addBatchFavorites();assert.equal(c.favorites.length,1201);
  assert.deepEqual(calls.map(x=>x.length),[500,500,500,201]);assert.equal(calls[2][0],'song-500');
});
test('pause network failure re-enables the same button even if event.currentTarget was cleared',async()=>{
  let handler;
  const button={disabled:false,addEventListener:(type,fn)=>{handler=fn;}},host={append(node){node.parentElement=this;}};
  const panel={parentElement:host,innerHTML:'',querySelector:s=>s==='[data-pause-resource-job]'?button:s==='.job-current'||s==='progress'?{}:null,querySelectorAll:s=>s==='.job-metrics b'?[{},{},{},{}]:[]};
  const c=vm.createContext({page:'resource-search',resourceSearchSelection:new Set(),esc:String,localStorage:{getItem:()=>''},adminSession:null,showEditNotice(){},cloud:{pauseResourceSearch:async()=>{throw Error('offline');}},document:{getElementById:()=>panel,querySelector:s=>s==='[data-resource-job-host]'?host:null}});
  vm.runInContext(source('tools')+source('vocal-jobs'),c);
  vm.runInContext("resourceSearchJob={id:'j',status:'running',track_ids:['a'],completed:0,added:0,failures:[]};displayResourceSearchProgress()",c);
  const event={currentTarget:button},promise=handler(event);event.currentTarget=null;await promise;
  vm.runInContext('displayResourceSearchProgress()',c);assert.equal(button.disabled,false);
});
test('IME commit preserves a middle selection and focus restoration does not scroll',()=>{
  const handlers={},commits=[];
  const c=vm.createContext({songPage:2,setTimeout,clearTimeout});
  vm.runInContext(source('interactions'),c);
  const input={value:'Dream',isConnected:true,id:'search',selectionStart:1,selectionEnd:1,selectionDirection:'none',addEventListener:(name,fn)=>{handlers[name]=fn;}};
  c.bindImeSearch(input,(value,selection)=>commits.push({value,selection}));
  input.value='aDream';handlers.keydown({key:'Enter'});
  assert.equal(commits[0].selection.start,1);
  let focused,range;
  c.restoreSearchFocus({focus:value=>focused=value,setSelectionRange:(...args)=>range=args},commits[0].selection);
  assert.equal(focused.preventScroll,true);assert.deepEqual(range,[1,1,'none']);
});
test('history retention keeps the newest version and bounds both count and bytes',()=>{
  const c=vm.createContext({window:{}});vm.runInContext(source('library-history'),c);
  const {keep,policy}=c.window.NicokaraHistory;
  assert.equal(keep(1,policy.maxBytes+1),true);
  assert.equal(keep(2,policy.maxBytes+1),false);
  assert.equal(keep(policy.maxSnapshots+1,1),false);
  assert.equal(keep(2,2*13*1024*1024),true);
});
test('task metric updates preserve the panel DOM and focused action buttons',()=>{
  let writes=0;
  const current={textContent:'old'},targetProgress={max:10,value:1},next={textContent:'new'};
  const nodes=selector=>selector==='progress'?[{max:10,value:2}]:[next];
  const c=vm.createContext({document:{createElement:()=>({content:{querySelectorAll:nodes},innerHTML:''})}});
  vm.runInContext(source('task-progress'),c);
  const host={set innerHTML(value){writes++;},querySelectorAll:selector=>selector==='progress'?[targetProgress]:[current]};
  c.updateTaskProgress(host,'same','first');c.updateTaskProgress(host,'same','second');
  assert.equal(writes,1);assert.equal(current.textContent,'new');assert.equal(targetProgress.value,2);
});
