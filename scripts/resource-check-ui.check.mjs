import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

test('manual check submits a private-only selection and excludes unrelated unavailable resources',async()=>{
 const submitted=[],notices=[];
 const ctx=vm.createContext({
  videos:[{id:'private',available:false,tagIds:['resource-unavailable'],resourceCheck:{status:'unavailable',reasonCode:'owner_only'}},{id:'deleted',available:false,tagIds:['resource-unavailable']}],
  batchSelectedVideoIds:new Set(['private','deleted']),batchSelectedTrackIds:new Set(),
  hasUnsavedEditChanges:()=>false,showEditNotice:message=>notices.push(message),render:()=>{},
  page:'resource-search',document:{querySelector:()=>null},currentUser:null,adminSession:null,
  cloud:{startResourceCheck:async ids=>{submitted.push([...ids]);return {id:'job',total:ids.length,groups:1};}}
 });
 vm.runInContext(readFileSync('src/app/core/view.js','utf8'),ctx);
 vm.runInContext(readFileSync('src/app/tasks/resource-check.js','utf8'),ctx);
 ctx.render=()=>{};
 await ctx.startSelectedResourceCheck();
 assert.deepEqual(submitted,[['private']]);assert.equal(ctx.batchSelectedVideoIds.size,0);
 assert(notices.some(message=>message.includes('已提交 1 个资源')));
});
