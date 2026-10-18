import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('select all spans result pages, respects filtered results and deduplicates resources',()=>{
 const context=vm.createContext({batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set()});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),context);
 context.results=Array.from({length:45},(_,i)=>({track:{id:`t${i}`},versions:[{videos:[{id:`v${i}`}]}]}));
 vm.runInContext('selectAllBatchResults(results,false)',context);
 assert.equal(context.batchSelectedTrackIds.size,45);assert.equal(context.batchSelectedVideoIds.size,0);
 vm.runInContext('selectAllBatchResults(results,true);selectAllBatchResults(results,true)',context);
 assert.equal(context.batchSelectedVideoIds.size,45);assert.equal(context.batchSelectedTrackIds.size,45);
 context.batchSelectedTrackIds.clear();context.batchSelectedVideoIds.clear();
 vm.runInContext('selectAllBatchResults(results.slice(0,3),true)',context);
 assert.equal(context.batchSelectedTrackIds.size,3);assert.equal(context.batchSelectedVideoIds.size,3);
});
test('notes have no display or editing controls',()=>{
 const view=fs.readFileSync('src/app/core/view.js','utf8'),bind=fs.readFileSync('src/app/core/interactions.js','utf8');
 assert.ok(!/备注|data-track-note|data-video-note|toggle-all-notes/.test(view+bind));
});
test('select all resources spans filtered pages without selecting songs',()=>{
 const context=vm.createContext({batchSelectedTrackIds:new Set(),batchSelectedVideoIds:new Set()});
 vm.runInContext(fs.readFileSync('src/app/tasks/tools.js','utf8'),context);
 context.results=Array.from({length:45},(_,i)=>({track:{id:`t${i}`},versions:[{videos:[{id:`v${i}`},{id:`v${i}`}]}]}));
 vm.runInContext('selectAllBatchResources(results);selectAllBatchResources(results)',context);
 assert.equal(context.batchSelectedTrackIds.size,0);assert.equal(context.batchSelectedVideoIds.size,45);
});
