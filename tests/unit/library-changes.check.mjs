import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {browserSourcePath} from '../helpers/browser-source.mjs';
import {saveLibraryChanges} from '../../server/library/library.mjs';
const ctx=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('src/app/library/library-changes.js','utf8'),ctx);
const api=ctx.window.NicokaraLibraryChanges, clone=v=>JSON.parse(JSON.stringify(v));
const library=()=>({tags:[{id:'on',name:'On Vocal',scope:'video'}],tracks:[{id:'t',title:'Song',aliases:[],tagIds:[]}],versions:[{id:'v',trackId:'t',displayName:'Singer',tagIds:[]}],videos:[{id:'r',songVersionId:'v',title:'Video',url:'https://www.bilibili.com/video/BVtest/',tagIds:['on']}]});
function syncApp(remote,entries={}, overrides={}) {
 const context=vm.createContext({window:{},setTimeout:()=>0,clearTimeout(){}});
 for(const name of ['library-changes','sync-controller'])vm.runInContext(fs.readFileSync(browserSourcePath(name),'utf8'),context);
 let local=clone(remote.data), state=clone(remote), calls=[];
 const storageValues=new Map(Object.entries(entries)), storage={getItem:k=>storageValues.get(k)??null,setItem:(k,v)=>storageValues.set(k,v),removeItem:k=>storageValues.delete(k)};
 const cloud={configured:true,loadLibraryState:async()=>clone(state),loadLibraryVersion:async()=>clone(remote),saveLibrary:async()=>{throw new Error('Whole library writes forbidden');},saveLibraryChanges:async changes=>{calls.push(clone(changes));const result=api.apply(state.data,changes);if(result.conflicts.length)throw Object.assign(new Error('Conflict'),{code:'LIBRARY_CONFLICT',conflicts:result.conflicts});state={data:clone(result.data),version:`v${calls.length+1}`};return clone(state);},...overrides};
 const sync=context.window.NicokaraLibrarySync.create({cloud,storage,getLocal:()=>local,applyRemote:data=>{local=clone(data);},onState(){}});
 return {sync,calls,storage,getLocal:()=>local,setLocal:v=>{local=clone(v);},setRemote:v=>{state=clone(v);},getRemote:()=>state};
}
test('different records and different fields on the same song merge without touching remote resources',()=>{
 const base=library(),local=clone(base),remote=clone(base);local.tracks[0].title='Local title';remote.tracks[0].note='Remote note';remote.videos.push({...remote.videos[0],id:'new'});
 const patch=api.diff(base,local);assert.equal(patch.length,1);assert.equal(patch[0].fields.length,1);
 const merged=api.apply(remote,patch);assert.equal(merged.conflicts.length,0);assert.equal(merged.data.tracks[0].title,'Local title');assert.equal(merged.data.tracks[0].note,'Remote note');assert.equal(merged.data.videos.length,2);
});
test('same field differs => conflict; identical changes and lost-response retries are idempotent',()=>{
 const base=library(),local=clone(base),remote=clone(base);local.tracks[0].title='Local';remote.tracks[0].title='Remote';
 const patch=api.diff(base,local), merged=api.apply(remote,patch);assert.equal(merged.conflicts[0].field,'title');assert.equal(merged.data.tracks[0].title,'Remote');assert.equal(api.apply(local,patch).conflicts.length,0);
});
test('delete/edit, edit/delete and conflicting ID reuse remain protected',()=>{
 const base=library(),deleted=clone(base),remote=clone(base);deleted.videos=[];remote.videos[0].title='Edited';assert.equal(api.apply(remote,api.diff(base,deleted)).conflicts.length,1);
 assert.equal(api.apply(deleted,api.diff(base,remote)).conflicts.length,1);
 const added=clone(base);added.videos.push({...base.videos[0],id:'new'});const reused=clone(added);reused.videos[1].title='Other';assert.equal(api.apply(reused,api.diff(base,added)).conflicts.length,1);
 assert.equal(api.apply(deleted,api.diff(base,deleted)).conflicts.length,0);
});
test('absence, null and empty values remain distinct; unsafe or repeated field changes are rejected',()=>{
 const base=library(),local=clone(base);local.tracks[0].note=null;let result=api.apply(base,api.diff(base,local));assert.equal(result.data.tracks[0].note,null);const cleared=clone(local);delete cleared.tracks[0].note;result=api.apply(local,api.diff(local,cleared));assert.equal(Object.hasOwn(result.data.tracks[0],'note'),false);
 assert.throws(()=>api.apply(base,[{group:'tracks',id:'t',type:'update',fields:[{field:'__proto__',before:{},after:{value:{}}}]}]),/无效/);
});
test('offline edits rebase onto a changed cloud baseline and retain both changes',async()=>{
 const base={data:library(),version:'v1'},app=syncApp(base,{'nicokara-library-dirty':'1','nicokara-library-baseline':JSON.stringify(base)}),local=clone(base.data),remote=clone(base.data);local.tracks[0].title='Offline title';remote.tracks[0].note='Other device';app.setLocal(local);app.setRemote({data:remote,version:'v2'});
 assert.equal(await app.sync.initialize(),true);assert.equal(app.getLocal().tracks[0].note,'Other device');assert.equal(app.getRemote().data.tracks[0].title,'Offline title');assert.equal(app.storage.getItem('nicokara-library-dirty'),null);
});
test('legacy version-only baselines recover from server history before submitting patches',async()=>{
 const base={data:library(),version:'v1'},app=syncApp(base,{'nicokara-library-dirty':'1','nicokara-library-baseline':JSON.stringify({version:'v1'})}),local=clone(base.data),remote=clone(base.data);local.tracks[0].title='Local';remote.tracks[0].note='Cloud';app.setLocal(local);app.setRemote({data:remote,version:'v2'});assert.equal(await app.sync.initialize(),true);assert.equal(app.getLocal().tracks[0].note,'Cloud');
});
test('in-flight edits are rebased before the next patch, preserving background-added resources',async()=>{
 let release,entered;const started=new Promise(resolve=>{entered=resolve;}),base={data:library(),version:'v1'};
 let count=0,remote=clone(base.data);
 const app=syncApp(base,{}, {saveLibraryChanges:async patch=>{count++;remote=api.apply(remote,patch).data;if(count===1){entered();await new Promise(resolve=>{release=resolve;});remote.videos.push({...remote.videos[0],id:'background'});}return {data:clone(remote),version:`v${count+1}`};}});
 await app.sync.initialize();let local=app.getLocal();local.tracks[0].title='First';app.setLocal(local);app.sync.markDirty();const saving=app.sync.retry();await started;local=app.getLocal();local.tracks[0].note='Second';app.setLocal(local);app.sync.markDirty();release();await saving;
 assert.equal(count,2);assert.equal(app.getLocal().videos.length,2);assert.equal(app.getLocal().tracks[0].note,'Second');
});
test('field choices preserve unrelated cloud edits and refuse unapproved newer values',async()=>{
 const base={data:library(),version:'v1'},app=syncApp(base);await app.sync.initialize();const local=clone(base.data),remote=clone(base.data);local.tracks[0].title='Local';remote.tracks[0].title='Cloud';remote.tracks[0].note='Keep';app.setLocal(local);app.setRemote({data:remote,version:'v2'});app.sync.markDirty();assert.equal(await app.sync.retry(),false);
 const issues=await app.sync.inspectConflicts({data:remote}),key=JSON.stringify(['tracks','t','title']),choices={[key]:{use:'local',local:issues[0].local,remote:issues[0].remote}};
 const changed=clone(remote);changed.tracks[0].title='Newer';app.setRemote({data:changed,version:'v3'});await assert.rejects(app.sync.resolveFields(choices),/已有更新/);assert.equal(app.getLocal().tracks[0].title,'Local');
 app.setRemote({data:remote,version:'v2'});assert.equal(await app.sync.resolveFields(choices),true);assert.equal(app.getLocal().tracks[0].title,'Local');assert.equal(app.getLocal().tracks[0].note,'Keep');
});
test('server rejects parent deletion if a concurrent child resource would be orphaned and rolls back',async()=>{
 const base=library(),local=clone(base),remote=clone(base);local.videos=[];local.versions=[];local.tracks=[];remote.videos.push({...base.videos[0],id:'concurrent'});let rolledBack=false,updated=false;
 const pool={connect:async()=>({query:async sql=>{if(sql.startsWith('SELECT data'))return {rows:[{data:remote,version:'v2'}]};if(sql==='ROLLBACK')rolledBack=true;if(sql.startsWith('UPDATE'))updated=true;return {rows:[]};},release(){}})};
 await assert.rejects(saveLibraryChanges(pool,api.diff(base,local)),error=>error.code==='LIBRARY_CONFLICT'&&error.conflicts[0].group==='relations');assert.equal(rolledBack,true);assert.equal(updated,false);
});

test('server-managed status and uploader tags do not cause false conflicts or duplicate-add failures',()=>{
 const base=library();base.tags.push({id:'unrecorded',name:'未收录',scope:'track'});base.tracks[0].tagIds=['unrecorded'];const local=clone(base);local.tracks[0].tagIds.push('on');const remote=clone(base);remote.tracks[0].tagIds=[];const merged=api.apply(remote,api.diff(base,local));assert.equal(merged.conflicts.length,0);assert.deepEqual(clone(merged.data.tracks[0].tagIds),['on']);
 const add=clone(base);add.videos.push({...base.videos[0],id:'new'});const normalized=clone(add);normalized.videos[1].reviewEligible=true;assert.equal(api.apply(normalized,api.diff(base,add)).conflicts.length,0);
 const reordered=clone(base);reordered.videos[0].tagIds=['on','uploader-1'];reordered.videos[0].reviewEligible=true;assert.equal(api.diff(base,reordered).length,0);
});

test('ECS change adapter uses PATCH with field operations and exposes conflict details',async()=>{
 let submitted;const conflict={group:'tracks',id:'t',field:'title',local:{value:'Local'},remote:{value:'Remote'}};
 const context=vm.createContext({window:{NICOKARA_CLOUD_CONFIG:{provider:'ecs'}},AbortSignal,fetch:async(url,options)=>{submitted={url,options};return {ok:false,status:409,json:async()=>({message:'Conflict',code:'LIBRARY_CONFLICT',conflicts:[conflict]})};}});
 vm.runInContext(fs.readFileSync('src/cloud.js','utf8'),context);const base=library(),local=clone(base);local.tracks[0].title='Local';
 await assert.rejects(context.window.NikoCloud.saveLibraryChanges(api.diff(base,local),'admin'),error=>error.code==='LIBRARY_CONFLICT'&&error.conflicts[0].field==='title');
 assert.equal(submitted.options.method,'PATCH');assert.equal(submitted.options.headers.Authorization,'Bearer admin');assert.equal(JSON.parse(submitted.options.body).changes[0].fields[0].field,'title');assert.equal(Object.hasOwn(JSON.parse(submitted.options.body),'data'),false);
});
test('an old baseline absent from history does not guess or overwrite pending local edits',async()=>{
 const base={data:library(),version:'v1'},app=syncApp(base,{'nicokara-library-dirty':'1','nicokara-library-baseline':JSON.stringify({version:'ancient'})},{loadLibraryVersion:async()=>null});const local=clone(base.data);local.tracks[0].title='Keep me';app.setLocal(local);
 assert.equal(await app.sync.initialize(),false);assert.equal(app.sync.state.status,'conflict');assert.equal(app.calls.length,0);assert.equal(app.getLocal().tracks[0].title,'Keep me');
});

test('compact transport reproduces derived server fields, background additions and deletions',()=>{
 const base=library(),remote=clone(base);remote.tracks[0].note='Changed';remote.videos[0].reviewEligible=true;remote.videos.push({...remote.videos[0],id:'new'});remote.tags.push({id:'uploader-1',name:'UP',scope:'video'});remote.videos[1].tagIds.push('uploader-1');const result=api.applyDelta(base,api.delta(base,remote));assert.deepEqual(clone(result),remote);
 const deleted=clone(remote);deleted.videos.splice(0,1);assert.deepEqual(clone(api.applyDelta(remote,api.delta(remote,deleted))),deleted);
});
test('ECS compact sync reconstructs the response using the requested exact baseline',async()=>{
 const base={data:library(),version:'v1'},remote=clone(base.data);remote.tracks[0].title='Local';remote.videos.push({...remote.videos[0],id:'background'});let sent,timeout;
 const context=vm.createContext({window:{NICOKARA_CLOUD_CONFIG:{provider:'ecs'},NicokaraLibraryChanges:api},AbortSignal:{timeout:ms=>{timeout=ms;return undefined;}},fetch:async(url,options)=>{sent=JSON.parse(options.body);return {ok:true,status:200,json:async()=>({baseVersion:'v1',version:'v2',delta:api.delta(base.data,remote)})};}});
 vm.runInContext(fs.readFileSync('src/cloud.js','utf8'),context);const result=await context.window.NikoCloud.saveLibraryChanges([], '',base);assert.deepEqual(clone(result.data),remote);assert.equal(sent.compact,true);assert.equal(sent.baseVersion,'v1');assert.equal(timeout,60000);assert.equal(Object.hasOwn(sent,'data'),false);
});
test('timeout during response body reading is retryable and never mistaken for success',async()=>{
 const context=vm.createContext({window:{NICOKARA_CLOUD_CONFIG:{provider:'ecs'}},AbortSignal,fetch:async()=>({ok:true,status:200,json:async()=>{throw Object.assign(new Error('signal timed out'),{name:'TimeoutError'});}})});vm.runInContext(fs.readFileSync('src/cloud.js','utf8'),context);
 await assert.rejects(context.window.NikoCloud.saveLibraryChanges([],''),error=>error.code==='REQUEST_TIMEOUT'&&error.retryable===true);
});
test('temporary timeouts get three bounded automatic retries and retain dirty edits',async()=>{
 const timers=[],values=new Map(),base={data:library(),version:'v1'};let writes=0,local=clone(base.data);
 const context=vm.createContext({window:{},setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimeout(){}});for(const name of ['library-changes','sync-controller'])vm.runInContext(fs.readFileSync(browserSourcePath(name),'utf8'),context);
 const sync=context.window.NicokaraLibrarySync.create({cloud:{configured:true,loadLibraryState:async()=>clone(base),saveLibraryChanges:async()=>{writes++;throw Object.assign(new Error('timeout'),{retryable:true,code:'REQUEST_TIMEOUT'});}},storage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},getLocal:()=>local,applyRemote:data=>{local=clone(data);},onState(){}});
 await sync.initialize();local.tracks[0].title='Unsynced';sync.markDirty();timers.length=0;await sync.retry();const delays=[];while(timers.length){const {fn,ms}=timers.shift();delays.push(ms);fn();await new Promise(resolve=>setImmediate(resolve));}
 assert.deepEqual(delays,[2000,5000,10000]);assert.equal(writes,4);assert.equal(values.get('nicokara-library-dirty'),'1');assert.equal(sync.state.status,'error');assert.equal(local.tracks[0].title,'Unsynced');
});

test('manual uploader and status label metadata produces updates rather than duplicate adds',()=>{
 const base=library();base.tags.push({id:'uploader-123',name:'Original',scope:'video'},{id:'unrecorded',name:'未收录',scope:'track'});const local=clone(base);
 for(const tag of local.tags.filter(t=>t.id==='uploader-123'||t.id==='unrecorded')){tag.name='Edited';tag.userEdited=true;tag.sidebarScope=tag.scope==='video'?'resource':'song';tag.sidebarGroup='手动分组';tag.sidebarOrder=0;}
 const changes=api.diff(base,local);assert.equal(changes.length,2);assert.ok(changes.every(c=>c.type==='update'));const merged=api.apply(base,changes);assert.equal(merged.conflicts.length,0);assert.equal(merged.data.tags.find(t=>t.id==='uploader-123').name,'Edited');
});
test('record conflicts offer actual local records and allow retaining local deletion or restoring a cloud-deleted record',async()=>{for(const removeLocal of [true,false]){const base={data:library(),version:'v1'},app=syncApp(base);await app.sync.initialize();const local=clone(base.data),remote=clone(base.data);if(removeLocal){local.videos=[];remote.videos[0].title='Cloud edit';}else{local.videos[0].title='Local edit';remote.videos=[];}app.setLocal(local);app.setRemote({data:remote,version:'v2'});app.sync.markDirty();await app.sync.retry();const issues=await app.sync.inspectConflicts({data:remote});assert.equal(issues[0].field,null);const issue=issues[0];assert.equal(issue.local.value?.title,removeLocal?undefined:'Local edit');const choices={[JSON.stringify([issue.group,issue.id,issue.field])]:{use:'local',local:issue.local,remote:issue.remote}};assert.equal(await app.sync.resolveFields(choices),true);assert.equal(app.getLocal().videos.length,removeLocal?0:1);if(!removeLocal)assert.equal(app.getLocal().videos[0].id,'r');}});
test('conflict chooser contains a valid explicit local option',()=>{const ui=fs.readFileSync('src/app/sync/sync-ui.js','utf8');assert.ok(ui.includes('data-use="local" aria-pressed="false">保留本机内容</button>'));assert.doesNotMatch(ui,/issues.every\(issue => issue.field\)/);});

test('direct conflict buttons select local content and only enable merging after all choices',()=>{const source=fs.readFileSync('src/app/sync/sync-ui.js','utf8');const handler=source.slice(source.indexOf('const picks='),source.indexOf('merge.onclick = async'));const buttons=[0,1].flatMap(index=>['local','remote'].map(use=>({dataset:{conflictPick:String(index),use},setAttribute(key,value){this[key]=value;}}))),selectors=[{value:''},{value:''}],merge={disabled:true};const c=vm.createContext({fields:{querySelectorAll:()=>buttons},selectors,merge});vm.runInContext(handler,c);buttons[0].onclick();assert.equal(selectors[0].value,'local');assert.equal(buttons[0]['aria-pressed'],'true');assert.equal(merge.disabled,true);buttons[2].onclick();assert.equal(selectors[1].value,'local');assert.equal(merge.disabled,false);buttons[1].onclick();assert.equal(selectors[0].value,'remote');assert.equal(buttons[0]['aria-pressed'],'false');});
