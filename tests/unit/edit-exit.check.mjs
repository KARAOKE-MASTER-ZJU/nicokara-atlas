import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync('src/app/library/library.js','utf8');
function setup(dirty=true){
 const buttons=Object.fromEntries(['[data-edit-stay]','[data-edit-discard]','[data-edit-save]','.edit-exit-error'].map(k=>[k,{disabled:false,hidden:true}]));
 const listeners={};let dialogCount=0;
 const dialog={setAttribute(){},querySelector:s=>buttons[s],querySelectorAll:()=>Object.values(buttons).slice(0,3),addEventListener:(name,fn)=>{listeners[name]=fn;},showModal(){},close(){},remove(){}};
 const c={tags:[],tracks:[{id:'t',note:'original'}],versions:[],videos:[],favorites:[],editMode:true,editSnapshot:null,researching:false,newCustomTagIds:[],showEditNotes:false,editTrackId:'',page:'library',batchMode:false,batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set(),document:{activeElement:{focus(){}},createElement:()=>{dialogCount++;return dialog;},body:{appendChild(){}}},render(){},showEditNotice(){},rebuildIndexes(){}};
 c.libraryStorage={saving:false};c.classifyLibraryTags=()=>{};
 c.editSnapshot=JSON.stringify({tags:c.tags,tracks:c.tracks,versions:c.versions,videos:c.videos,favorites:c.favorites});if(dirty)c.tracks[0].note='changed';
 vm.createContext(c);vm.runInContext(source,c);
 return {c,buttons,listeners,dialogCount:()=>dialogCount};
}
test('exit without changes leaves immediately; navigation outside edit mode still renders',async()=>{
 const {c,dialogCount}=setup(false);let navigated=0,renders=0;c.render=()=>renders++;
 assert.equal(await c.requestEditExit(()=>navigated++),true);assert.equal(c.editMode,false);assert.equal(dialogCount(),0);assert.equal(navigated,1);
 await c.requestEditExit(()=>navigated++);assert.equal(navigated,2);assert.equal(renders,2);
});
test('continue closes the prompt; Escape preserves the open prompt and draft',async()=>{
 const {c,buttons,listeners,dialogCount}=setup();let left=false;
 const first=c.requestEditExit(()=>{left=true;});assert.equal(await c.requestEditExit(),false);buttons['[data-edit-stay]'].onclick();assert.equal(await first,false);
 assert.equal(left,false);assert.equal(c.editMode,true);assert.equal(c.tracks[0].note,'changed');assert.equal(dialogCount(),1);
 const second=c.requestEditExit();let prevented=false;listeners.cancel({preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(c.editMode,true);buttons['[data-edit-stay]'].onclick();assert.equal(await second,false);
});
test('discard restores the snapshot before navigating',async()=>{
 const {c,buttons}=setup();let observed;
 const pending=c.requestEditExit(()=>{observed=c.tracks[0].note;});buttons['[data-edit-discard]'].onclick();assert.equal(await pending,true);assert.equal(observed,'original');assert.equal(c.editMode,false);
});
test('save failure keeps dialog and draft; successful retry is required before navigation',async()=>{
 const {c,buttons}=setup();let left=false;c.saveEditChanges=async()=>false;
 const pending=c.requestEditExit(()=>{left=true;});await buttons['[data-edit-save]'].onclick();assert.equal(left,false);assert.equal(c.editMode,true);assert.equal(buttons['.edit-exit-error'].hidden,false);
 c.saveEditChanges=async()=>{c.editMode=false;return true;};await buttons['[data-edit-save]'].onclick();assert.equal(await pending,true);assert.equal(left,true);
});
test('storage failure keeps actual editing session and its snapshot',async()=>{
 const {c}=setup();const snapshot=c.editSnapshot;c.cleanupUnusedTags=()=>{};c.saveVersionBackup=async()=>{};c.persistLibrary=()=>{throw new Error('quota');};
 assert.equal(await c.saveEditChanges(),false);assert.equal(c.editMode,true);assert.equal(c.editSnapshot,snapshot);assert.equal(c.tracks[0].note,'changed');
});
test('refresh and tab closing only prompt for actual unsaved changes',()=>{
 const {c}=setup(false);let prevented=0;const event={preventDefault(){prevented++;}};
 c.guardEditUnload(event);assert.equal(prevented,0);c.tracks[0].note='new';c.guardEditUnload(event);assert.equal(prevented,1);assert.equal(event.returnValue,'');
});
