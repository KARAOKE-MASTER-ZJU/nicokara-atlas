import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('one drop tags selected tracks and resources, respects scope, exclusivity and readonly tags',()=>{
 const ctx=vm.createContext({window:{scrollTo(){}},document:{querySelector(){return null;}},editMode:true,batchMode:true,batchSelectedTrackIds:new Set(['a','b']),batchSelectedVideoIds:new Set(['va','vb']),tracks:[{id:'a',tagIds:[]},{id:'b',tagIds:[]},{id:'c',tagIds:[]}],versions:[{id:'a1',trackId:'a',tagIds:[]},{id:'b1',trackId:'b',tagIds:[]}],videos:[{id:'va',songVersionId:'a1',tagIds:['off'],reviewEligible:true},{id:'vb',songVersionId:'b1',tagIds:['off']},{id:'vc',tagIds:[]}],tag:id=>({scope:id==='project'?'track':'video'}),persistLibrary(){},rebuildIndexes(){},render(){},showEditNotice(){}});
 for(const p of ['src/vocal-tags.js','src/app/library/batch-tags.js'])vm.runInContext(fs.readFileSync(p,'utf8'),ctx);
 assert.equal(vm.runInContext("droppedTagTargets('a','project','track').length",ctx),2);
 assert.ok(ctx.tracks.every(t=>!t.tagIds.length));
 assert.equal(vm.runInContext("applyDroppedTag('a','project','track')",ctx),2);
 assert.equal(ctx.tracks[2].tagIds.length,0);
 assert.equal(vm.runInContext("applyDroppedTag('va','on','video')",ctx),2);
 assert.ok(ctx.videos.slice(0,2).every(v=>v.tagIds.includes('on')&&!v.tagIds.includes('off')));
 assert.equal(vm.runInContext("applyDroppedTag('va','vocal-unmarked','video')",ctx),2);
 assert.ok(ctx.videos.slice(0,2).every(v=>v.tagIds.includes('vocal-unmarked')&&!v.tagIds.includes('on')&&!v.tagIds.includes('off')));
 assert.equal(vm.runInContext("applyDroppedTag('va','off','video')",ctx),2);
 assert.ok(ctx.videos.slice(0,2).every(v=>v.tagIds.includes('off')&&!v.tagIds.includes('vocal-unmarked')));
 assert.equal(vm.runInContext("droppedTagTargets('va','pending-review','video').length",ctx),1);
 assert.equal(vm.runInContext("applyDroppedTag('va','pending-review','video')",ctx),1);
 assert.equal(vm.runInContext("applyDroppedTag('va','uploader-123','video')",ctx),0);
 assert.equal(vm.runInContext("applyDroppedTag('a','performer-test','track')",ctx),0);
 assert.equal(vm.runInContext("applyDroppedTag('a','project','track')",ctx),0);
});

test('batch removal affects only selected song descendants and selected resources, preserving readonly tags',()=>{
 const ctx=vm.createContext({editMode:true,batchSelectedTrackIds:new Set(['a']),batchSelectedVideoIds:new Set(['vb']),tracks:[{id:'a',tagIds:['custom-x','performer-a','unrecorded']},{id:'b',tagIds:['custom-x']}],versions:[{id:'a1',trackId:'a',tagIds:['custom-x']},{id:'b1',trackId:'b',tagIds:['custom-x']}],videos:[{id:'va',songVersionId:'a1',tagIds:['custom-x','on','uploader-1']},{id:'vb',songVersionId:'b1',tagIds:['custom-x']},{id:'vc',songVersionId:'b1',tagIds:['custom-x']}],persistLibrary(){},rebuildIndexes(){},render(){},showEditNotice(){}});
 vm.runInContext(fs.readFileSync('src/app/library/batch-tags.js','utf8'),ctx);
 assert.equal(vm.runInContext("removeBatchTags(['custom-x','performer-a','uploader-1','unrecorded'])",ctx),4);
 assert.ok(ctx.tracks[0].tagIds.includes('performer-a'));assert.ok(ctx.tracks[0].tagIds.includes('unrecorded'));
 assert.ok(ctx.videos[0].tagIds.includes('on'));assert.ok(ctx.videos[0].tagIds.includes('uploader-1'));
 assert.ok(ctx.tracks[1].tagIds.includes('custom-x'));assert.ok(ctx.versions[1].tagIds.includes('custom-x'));assert.ok(ctx.videos[2].tagIds.includes('custom-x'));
 ctx.editMode=false;assert.equal(vm.runInContext("removeBatchTags(['on'])",ctx),0);
});
