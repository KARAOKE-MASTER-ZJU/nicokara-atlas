import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('src/app/core/state.js','utf8').replace(/\r\n/g,'\n');
const cleanup=source.slice(source.indexOf('function cleanupUnusedTags('),source.indexOf('\n\nrebuildIndexes();',source.indexOf('function cleanupUnusedTags(')));
test('explicit save cleanup removes unused tags including custom tags',()=>{
 const ctx=vm.createContext({editMode:false,newCustomTagIds:[],selected:['custom-new','unused'],tracks:[],versions:[],videos:[],tags:[{id:'custom-new',scope:'custom'},{id:'unused',scope:'video'}]});
 vm.runInContext(cleanup,ctx);vm.runInContext('cleanupUnusedTags(true);cleanupUnusedTags(true)',ctx);
 assert.equal(ctx.tags.length,0);assert.deepEqual(Array.from(ctx.selected),[]);
});
test('editing retains temporarily unassigned tags until editing is saved',()=>{
 const ctx=vm.createContext({editMode:true,newCustomTagIds:[],selected:[],tracks:[],versions:[],videos:[],tags:[{id:'project',scope:'track'}]});
 vm.runInContext(cleanup,ctx);vm.runInContext('cleanupUnusedTags()',ctx);assert.equal(ctx.tags.length,1);
});

test('saving deletes unused edited and grouped labels but retains settings and referenced labels',()=>{
 const ctx=vm.createContext({editMode:true,newCustomTagIds:[],selected:['unused'],tracks:[{tagIds:['used']}],versions:[],videos:[],tags:[{id:'unused',userEdited:true,sidebarGroup:'审核状态'},{id:'used'},{id:'settings-sidebar-groups'}]});
 vm.runInContext(cleanup,ctx);vm.runInContext('cleanupUnusedTags(true)',ctx);
 assert.deepEqual(Array.from(ctx.tags,t=>t.id),['used','settings-sidebar-groups']);assert.equal(ctx.selected.length,0);
});

test('ordinary persistence never deletes a newly created empty tag',()=>{
 const ctx=vm.createContext({editMode:true,newCustomTagIds:['new'],selected:[],tracks:[],versions:[],videos:[],tags:[{id:'new',userEdited:true}]});
 vm.runInContext(cleanup,ctx);vm.runInContext('cleanupUnusedTags()',ctx);assert.equal(ctx.tags.length,1);
 ctx.editMode=false;vm.runInContext('cleanupUnusedTags()',ctx);assert.equal(ctx.tags.length,1);
 ctx.newCustomTagIds=[];vm.runInContext('cleanupUnusedTags(true)',ctx);assert.equal(ctx.tags.length,0);
});
