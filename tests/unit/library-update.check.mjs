import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {browserSourcePath} from '../helpers/browser-source.mjs';
import {readLibraryUpdate} from '../../server/library/library.mjs';
const data=()=>({tags:[],tracks:[{id:'a',title:'Song',tagIds:[]}],versions:[],videos:[]});
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync('src/app/library/library-changes.js','utf8'),context);
const changes=context.window.NicokaraLibraryChanges;
test('unchanged library queries only its version',async()=>{
 let reads=0;
 const pool={query:async sql=>{reads++;assert.equal(sql,"SELECT version FROM library_state WHERE id = 'main'");return{rows:[{version:'v1'}]};}};
 assert.deepEqual(await readLibraryUpdate(pool,'v1'),{version:'v1',unchanged:true});assert.equal(reads,1);
});
test('small updates include exact changes and preserve record ordering',async()=>{
 const base=data();base.tracks.push({id:'b',title:'Other',tagIds:[],note:'x'.repeat(5000)});
 const next=structuredClone(base);next.tracks.reverse();next.tracks[1].title='Updated';
 const pool={query:async sql=>({rows:[sql.startsWith('SELECT version')?{version:'v2'}:sql.includes('library_history')?{version:'v1',data:base}:{version:'v2',data:next}]})};
 const result=await readLibraryUpdate(pool,'v1');assert.ok(result.delta);
 assert.deepEqual(JSON.parse(JSON.stringify(changes.applyDelta(base,result.delta))),next);
});
test('expired history falls back to a complete snapshot',async()=>{
 const current={version:'v2',data:data()};
 const pool={query:async sql=>({rows:sql.includes('library_history')?[]:[sql.startsWith('SELECT version')?{version:'v2'}:current]})};
 assert.deepEqual(await readLibraryUpdate(pool,'expired'),current);
});
function setup(update,{dirty=false,cached=true}={}){
 const ctx=vm.createContext({window:{},setTimeout:()=>0,clearTimeout(){}});
 for(const name of ['library-changes','sync-controller'])vm.runInContext(fs.readFileSync(browserSourcePath(name),'utf8'),ctx);
 const base=data(),entries=new Map([['nicokara-library-baseline',JSON.stringify({version:'v1',...(dirty?{data:base}:{})})]]);
 if(cached)entries.set('nicokara-library',JSON.stringify(base));
 if(dirty)entries.set('nicokara-library-dirty','1');
 let full=0,conditional=0,applied=0,writes=0,local=structuredClone(base),saved=0;
 const cloud={configured:true,loadLibraryState:async()=>{full++;return{version:'v1',data:base};},loadLibraryUpdate:async()=>{conditional++;return update;},saveLibraryChanges:async()=>{saved++;return{version:'v2',data:local};}};
 const sync=ctx.window.NicokaraLibrarySync.create({cloud,storage:{getItem:k=>entries.get(k)??null,setItem:(k,v)=>{writes++;entries.set(k,v);},removeItem:k=>entries.delete(k)},getLocal:()=>local,applyRemote:async value=>{applied++;local=value;},onState(){}});
 return{sync,entries,counts:()=>({full,conditional,applied,writes,saved}),local:()=>local};
}
test('warm startup skips full reads, rendering and cache writes',async()=>{
 const app=setup({version:'v1',unchanged:true});assert.equal(await app.sync.initialize(),true);
 assert.deepEqual(app.counts(),{full:0,conditional:1,applied:0,writes:0,saved:0});
});
test('incremental startup applies updates against the cached version',async()=>{
 const next=data();next.tracks[0].title='Updated';
 const app=setup({version:'v2',baseVersion:'v1',delta:changes.delta(data(),next)});
 assert.equal(await app.sync.initialize(),true);assert.equal(app.local().tracks[0].title,'Updated');assert.equal(app.counts().full,0);
});
test('clean baseline stores only a version; offline edits retain their exact full baseline',async()=>{
 const app=setup({version:'v1',unchanged:true});await app.sync.initialize();
 assert.deepEqual(JSON.parse(app.entries.get('nicokara-library-baseline')),{version:'v1'});
 app.local().tracks[0].title='Local edit';app.sync.markDirty();
 const baseline=JSON.parse(app.entries.get('nicokara-library-baseline'));
 assert.equal(baseline.data.tracks[0].title,'Song');assert.equal(app.entries.get('nicokara-library-dirty'),'1');
});
test('edits made during a version check are synced rather than discarded',async()=>{
 let resolve;const response=new Promise(done=>resolve=done),app=setup(response);
 const initializing=app.sync.initialize();app.local().tracks[0].title='In-flight edit';app.sync.markDirty();
 resolve({version:'v1',unchanged:true});assert.equal(await initializing,true);
 assert.equal(app.local().tracks[0].title,'In-flight edit');assert.equal(app.counts().saved,1);
 assert.equal(app.entries.has('nicokara-library-dirty'),false);
});
test('pending edits and missing caches use the safe existing sync path',async()=>{
 for(const option of [{dirty:true},{cached:false}]){
  const app=setup({version:'v1',unchanged:true},option);assert.equal(await app.sync.initialize(),true);
  assert.equal(app.counts().full,1);assert.equal(app.counts().conditional,0);
 }
});
test('mismatched incremental response falls back; failed version checks retain cache',async()=>{
 const wrong=setup({version:'v2',baseVersion:'wrong',delta:{}});assert.equal(await wrong.sync.initialize(),true);assert.equal(wrong.counts().full,1);
 const failed=setup({version:'wrong',unchanged:true});assert.equal(await failed.sync.initialize(),false);assert.equal(failed.local().tracks[0].title,'Song');assert.equal(failed.counts().writes,0);
});

test('recent exact snapshots support deltas when throttled background history has no baseline',async()=>{
 const {readLibrary}=await import('../../server/library/library.mjs');
 const base=data();base.tracks.push({id:'stable',title:'Other',tagIds:[],note:'x'.repeat(10000)});let current={version:'recent-a',data:base},historyReads=0;
 const pool={query:async sql=>{if(sql.includes('library_history')){historyReads++;return{rows:[]};}return{rows:[sql.startsWith('SELECT version')?{version:current.version}:structuredClone(current)]};}};
 const exposed=await readLibrary(pool);exposed.data.tracks[0].title='Caller mutation';
 current={version:'recent-b',data:structuredClone(base)};current.data.tracks[0].title='Background update';
 const result=await readLibraryUpdate(pool,'recent-a');assert.ok(result.delta);assert.equal(historyReads,0);
 assert.deepEqual(JSON.parse(JSON.stringify(changes.applyDelta(base,result.delta))),current.data);
 const otherPool={query:async sql=>({rows:sql.includes('library_history')?[]:[sql.startsWith('SELECT version')?{version:current.version}:current]})};
 assert.deepEqual(await readLibraryUpdate(otherPool,'recent-a'),current);
});

test('login and favorites finish while initial library request is still pending',async()=>{
 let resolveLibrary;const libraryRequest=new Promise(resolve=>resolveLibrary=resolve),events=[];
 const storage={initialize:async()=>{},getItem:()=>null,setItem(){},flush:async()=>{}};
 const ctx=vm.createContext({loadResourcePreferences:async()=>{},window:{scrollY:0,NicokaraLibraryStorage:{create:()=>storage},NicokaraLibrarySync:{create:()=>({initialize:()=>{events.push('library-start');return libraryRequest;}})}},cloud:{configured:true,restoreUserSession:async()=>{events.push('session-start');return{username:'Alice'};},getFavorites:async()=>{events.push('favorites');return ['song'];}},libraryStorage:null,librarySync:null,currentUser:'',favorites:[],adminSession:null,editMode:false,render(){events.push('render');},hasPendingEntryInput:()=>false,markLibraryViewUpdated(){},updateSyncStatus(){},localStorage:{setItem(){},removeItem(){}},document:{activeElement:null},showEditNotice(){}});
 const source=fs.readFileSync('src/app/sync/accounts.js','utf8');vm.runInContext(source.slice(source.indexOf('async function initializeCloud()'),source.indexOf('async function addBatchFavorites()')),ctx);
 ctx.refreshTaskProgress=()=>{events.push('tasks-refresh');return Promise.resolve();};
 const pending=ctx.initializeCloud();await new Promise(resolve=>setImmediate(resolve));
 assert.ok(events.includes('library-start'));assert.ok(events.includes('session-start'));assert.ok(events.includes('favorites'));assert.equal(ctx.currentUser,'Alice');assert.deepEqual(Array.from(ctx.favorites),['song']);
 assert.ok(events.includes('tasks-refresh'));assert.ok(events.indexOf('tasks-refresh')<events.indexOf('favorites'));
 resolveLibrary(true);await pending;
});

