import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function context(confirmed=true){const ctx=vm.createContext({editMode:true,tracks:[{id:'t'}],versions:[{id:'v',trackId:'t'}],videos:[{id:'one',songVersionId:'v'},{id:'two',songVersionId:'v'}],favorites:['t','v','one','two'],batchSelectedTrackIds:new Set(['t']),batchSelectedVideoIds:new Set(['one']),confirm:()=>confirmed,rebuildIndexes(){},render(){},showEditNotice(){}});vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),ctx);return ctx;}
test('resource deletion preserves songs, versions and unselected resources',()=>{const ctx=context();ctx.batchSelectedTrackIds.clear();vm.runInContext('deleteBatchSelection()',ctx);assert.equal(ctx.tracks.length,1);assert.equal(ctx.versions.length,1);assert.equal(ctx.videos.map(v=>v.id).join(),'two');assert.equal(ctx.favorites.join(),'t,v,two');assert.equal(ctx.batchSelectedVideoIds.size,0);});
test('song deletion removes its resources and declined deletion does nothing',()=>{const ctx=context();vm.runInContext('deleteBatchSelection()',ctx);assert.equal(ctx.tracks.length,0);assert.equal(ctx.versions.length,0);assert.equal(ctx.videos.length,0);const declined=context(false);vm.runInContext('deleteBatchSelection()',declined);assert.equal(declined.videos.length,2);});
