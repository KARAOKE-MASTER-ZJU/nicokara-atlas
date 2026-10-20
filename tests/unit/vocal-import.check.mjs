import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('fresh database without vocal labels imports and persists split On/Off pages',()=>{
 const saved=new Map();
 const context=vm.createContext({window:{},URL,console,librarySync:null,requireUserLogin:()=>true,libraryStorage:{setItem:(k,v)=>saved.set(k,v)},tags:[],tracks:[{id:'t',title:'Song',aliases:[],tagIds:[]}],versions:[{id:'v',trackId:'t',displayName:'Band',tagIds:[]}],videos:[],pendingDurationResources:new Set(),norm:s=>s.toLowerCase(),findTrackForImport:()=>({id:'t'}),rebuildIndexes(){},scheduleCloudLibrarySave(){},editMode:false,preserveExistingResources:true,screenDurationTags(){},cleanupUnusedTags(){},libraryDirtyKey:'dirty',localStorage:{setItem:(k,v)=>saved.set(k,v)}});
 for(const p of ['src/vocal-tags.js','src/search-rules.js','src/new-resource-rules.js','src/app/library/library.js','src/app/imports/recording.js'])vm.runInContext(fs.readFileSync(p,'utf8'),context);
 context.item={title:'【ニコカラ】「Song」',bvid:'BVTEST',parts:[{page:1,part:'On Vocal',duration:'3:00'},{page:2,part:'Off Vocal',duration:'3:00'}]};
 vm.runInContext("autoImportBilibili('Song',item,null,'Band','t')",context);
 const data=JSON.parse(saved.get('nicokara-library'));
 assert.ok(data.videos[0].tagIds.includes('on'));assert.ok(data.videos[1].tagIds.includes('off'));
 for(const id of ['on','off'])assert.equal(data.tags.find(t=>t.id===id).scope,'video');
 for(const video of data.videos)for(const id of video.tagIds)assert.ok(data.tags.some(t=>t.id===id));
});
