import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {resourceIdentity} from '../../shared/rules/search-rules.mjs';
const source=fs.readFileSync('src/app/library/resource-move.js','utf8');
function fixture(){
 const context=vm.createContext({URL,editMode:true,tracks:[{id:'a',title:'Source',tagIds:[]},{id:'b',title:'Target',tagIds:[]},{id:'c',title:'No original',tagIds:[]}],versions:[{id:'va',trackId:'a',displayName:'Singer',tagIds:['singer'],note:'credit'},{id:'vb',trackId:'b',displayName:'Other',tagIds:[]},{id:'vb2',trackId:'b',displayName:'Third',tagIds:[]}],videos:[{id:'r',songVersionId:'va',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2',title:'Resource',tagIds:['on','custom'],note:'keep',resourceCheck:{cid:'22'},priority:88}],favorites:['r'],window:{NicokaraSearchRules:{resourceIdentity}},crypto:{randomUUID:()=> 'new-id'},rebuildIndexes(){},render(){},recordEditUndo(){}});
 vm.runInContext(source,context);return context;
}
test('moving changes only the resource association and preserves IDs, metadata and favorites',()=>{
 const c=fixture(),before=structuredClone(c.videos[0]);c.moveResourceInEdit('r','b','vb2');
 assert.equal(c.videos[0].songVersionId,'vb2');assert.deepEqual({...c.videos[0],songVersionId:'va'},before);assert.deepEqual(c.favorites,['r']);assert.equal(c.videos.length,1);assert.equal(c.versions.length,3);
});
test('empty target creates an original with the source credit without moving sibling resources',()=>{
 const c=fixture();c.videos.push({...c.videos[0],id:'sibling'});c.moveResourceInEdit('r','c');
 const created=c.versions.find(v=>v.id==='version-moved-new-id');assert.equal(created.trackId,'c');assert.equal(created.displayName,'Singer');assert.deepEqual([...created.tagIds],['singer']);assert.equal(c.videos[0].songVersionId,created.id);assert.equal(c.videos[1].songVersionId,'va');
});
test('duplicate URL variants, stale targets, ambiguous originals and non-edit operations do not mutate the draft',()=>{
 for(const [track,version] of [['a','va'],['missing','vb'],['b',''],['b','va'],['c','stale']]){
  const c=fixture(),before=JSON.stringify([c.versions,c.videos]);assert.throws(()=>c.moveResourceInEdit('r',track,version));assert.equal(JSON.stringify([c.versions,c.videos]),before);
 }
 const c=fixture();c.videos.push({...c.videos[0],id:'existing',songVersionId:'vb',url:c.videos[0].url+'&share_source=copy'});assert.throws(()=>c.moveResourceInEdit('r','b','vb2'),/已包含同一资源/);assert.equal(c.videos[0].songVersionId,'va');
 c.editMode=false;assert.throws(()=>c.moveResourceInEdit('r','c'),/编辑模式/);
});
test('move participates in the existing edit undo and cancel snapshots',()=>{
 const c=fixture();Object.assign(c,{newCustomTagIds:[],researching:false,showEditNotice(){},batchMode:false,batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set(),showEditNotes:false,editTrackId:'',page:'library'});
 vm.runInContext(fs.readFileSync('src/app/library/library.js','utf8'),c);
 c.editSnapshot=JSON.stringify({tags:[],tracks:c.tracks,versions:c.versions,videos:c.videos,favorites:c.favorites});c.tags=[];c.render=()=>c.recordEditUndo();c.recordEditUndo();
 c.moveResourceInEdit('r','c');assert.equal(c.versions.length,4);c.undoEditOperation();assert.equal(c.videos[0].songVersionId,'va');assert.equal(c.versions.length,3);
 c.moveResourceInEdit('r','b','vb');c.cancelEditChanges();assert.equal(c.videos[0].songVersionId,'va');assert.equal(c.editMode,false);
});

test('moving saves as a field change and respects concurrent edits instead of delete-and-recreate',()=>{
 const c=fixture();c.tags=[];vm.runInContext(fs.readFileSync('src/app/library/library-changes.js','utf8'),c);const api=c.window.NicokaraLibraryChanges;
 const snapshot=()=>JSON.parse(JSON.stringify({tags:c.tags,tracks:c.tracks,versions:c.versions,videos:c.videos}));const before=snapshot();
 c.moveResourceInEdit('r','b','vb');const changes=api.diff(before,snapshot());assert.equal(changes.length,1);assert.equal(changes[0].type,'update');assert.equal(changes[0].id,'r');assert.equal(changes[0].fields.length,1);assert.equal(changes[0].fields[0].field,'songVersionId');
 const remote=structuredClone(before);remote.videos[0].title='Remote title';const merged=api.apply(remote,changes);assert.equal(merged.conflicts.length,0);assert.equal(merged.data.videos[0].title,'Remote title');assert.equal(merged.data.videos[0].songVersionId,'vb');
 remote.videos[0].songVersionId='vb2';assert.equal(api.apply(remote,changes).conflicts.length,1);
});

test('non-Bilibili resources with the same path retain distinct hosts and video query IDs',()=>{
 const c=fixture();c.URL=URL;c.videos[0].url='https://example.com/watch?v=1';c.videos.push({...c.videos[0],id:'other',songVersionId:'vb',url:'https://example.com/watch?v=2'});c.moveResourceInEdit('r','b','vb');assert.equal(c.videos[0].songVersionId,'vb');
});
