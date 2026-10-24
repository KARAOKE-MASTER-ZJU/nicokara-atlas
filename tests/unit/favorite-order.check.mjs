import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const context=vm.createContext({});
vm.runInContext(fs.readFileSync('src/app/sync/favorite-collections.js','utf8'),context);
const manual=(order,pairs)=>Array.from(context.planFavoriteManualOrder(order,new Map(pairs)));
test('manual numbering puts chosen songs first and preserves every unnumbered song in original order',()=>{
 const original=['a','b','c','d','e'];
 assert.deepEqual(manual(original,[['d','1'],['b','2']]),['d','b','a','c','e']);
 assert.deepEqual(manual(original,[['e','4'],['c','2']]),['c','e','a','b','d']);
 assert.deepEqual(manual(original,[]),original);
 assert.deepEqual(original,['a','b','c','d','e']);
});
test('manual numbering rejects duplicates and invalid positions without changing the input order',()=>{
 for(const pairs of [[['a','1'],['c','1']],[['a','0']],[['a','-1']],[['b','4']],[['c','1.5']],[['a','word']]])assert.throws(()=>manual(['a','b','c'],pairs),/编号/);
 assert.deepEqual(manual(['a','b','c'],[['deleted','1'],['c','2']]),['c','a','b']);
});
test('drag moves preserve all remaining songs and can move before or after a target',()=>{
 const original=['a','b','c','d'];
 assert.deepEqual(Array.from(context.moveFavoriteOrder(original,'d','b')),['a','d','b','c']);
 assert.deepEqual(Array.from(context.moveFavoriteOrder(original,'a','c',true)),['b','c','a','d']);
 assert.deepEqual(Array.from(context.moveFavoriteOrder(original,'a','a')),original);
 assert.deepEqual(Array.from(context.moveFavoriteOrder(original,'missing','a')),original);
});
