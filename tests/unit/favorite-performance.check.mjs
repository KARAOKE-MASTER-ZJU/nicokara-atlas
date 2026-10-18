import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function setup({configured=false,setFavorite=async()=>{}}={}) {
 const timers=[],frames=[],writes=[],notices=[];
 const button={isConnected:true,dataset:{fav:'song'},classList:{toggle(_,value){button.liked=value;}},setAttribute(name,value){this[name]=value;}};
 const context=vm.createContext({favorites:[],currentUser:'user',page:'library',editMode:false,batchMode:true,cloud:{configured,setFavorite},root:{querySelectorAll(){throw new Error('must update clicked button directly');}},localStorage:{setItem(_,value){writes.push(JSON.parse(value));}},render(){context.renders++;},showUserLogin(){context.logins++;},showEditNotice(message){notices.push(message);},setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){},requestAnimationFrame:fn=>frames.push(fn)});
 context.renders=0;context.logins=0;
 vm.runInContext(fs.readFileSync('src/app/sync/accounts.js','utf8'),context);
 return {context,button,timers,frames,writes,notices};
}
test('heart updates immediately in batch mode without a page render or synchronous storage write',async()=>{
 const {context,button,writes}=setup();
 await context.toggleFav('song',button);
 assert.equal(button.liked,true);assert.equal(button['aria-pressed'],'true');assert.equal(context.renders,0);assert.equal(writes.length,0);
 context.saveFavoriteCache();assert.deepEqual(writes,[['song']]);
 await context.toggleFav('song',button);assert.equal(button.liked,false);assert.equal(context.renders,0);
});
test('favorites page refresh is deferred and rapid clicks coalesce',async()=>{
 const {context,button,frames,timers}=setup();context.page='favorites';
 await context.toggleFav('song',button);await context.toggleFav('song',button);
 assert.equal(context.renders,0);assert.equal(frames.length,1);
 frames[0]();timers.at(-1)();assert.equal(context.renders,1);
});
test('writes to the same song serialize and failed latest change restores confirmed state',async()=>{
 let release;const calls=[];
 const pending=new Promise(resolve=>{release=resolve;});
 const {context,button,notices}=setup({configured:true,setFavorite:async(_,id,enabled)=>{calls.push({id,enabled});if(calls.length===1)await pending;else throw new Error('offline');}});
 const first=context.toggleFav('song',button);const second=context.toggleFav('song',button);
 await Promise.resolve();assert.equal(calls.length,1);assert.equal(button.liked,false);
 release();await first;await second;
 assert.deepEqual(calls.map(call=>call.enabled),[true,false]);assert.equal(button.liked,true);assert.equal(context.favorites.includes('song'),true);assert.equal(notices.length,1);assert.equal(context.renders,0);
});
test('older failure never rolls back a newer choice, and switched accounts remain untouched',async()=>{
 let reject;const pending=new Promise((_,r)=>{reject=r;});let calls=0;
 const {context,button,notices}=setup({configured:true,setFavorite:async()=>{if(++calls===1)await pending;}});
 const first=context.toggleFav('song',button),second=context.toggleFav('song',button);
 await Promise.resolve();reject(new Error('offline'));await first;await second;
 assert.equal(button.liked,false);assert.equal(notices.length,0);
 const next=context.toggleFav('song',button);context.currentUser='other';context.favorites=['other-song'];await next;
 assert.deepEqual(Array.from(context.favorites),['other-song']);
});
test('favorites tag counts scan visible results once and respect song, version and video favorites',()=>{
 const tags=[{id:'project',scope:'track'},{id:'singer',scope:'songVersion'},{id:'on',scope:'video'},{id:'off',scope:'video'}];
 const results=[{track:{id:'song',tagIds:['project']},versions:[{version:{id:'version',tagIds:['singer']},videos:[{id:'on-video',tagIds:['on']},{id:'off-video',tagIds:['off']}]}]}];
 const context=vm.createContext({page:'favorites',favorites:['off-video'],query:'',selected:[],countCache:{},tagsById:new Map(tags.map(tag=>[tag.id,tag])),tagTrackCounts:new Map(),filterResultCache:new Map()});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),context);
 let scans=0;context.filter=()=>{scans++;return results;};
 assert.deepEqual(tags.map(tag=>context.count(tag.id)),[1,1,0,1]);
 assert.deepEqual(tags.map(tag=>context.resourceCount(tag.id)),[1,1,0,1]);assert.equal(scans,1);
 context.favorites=['version'];context.countCache={};assert.deepEqual(tags.map(tag=>context.count(tag.id)),[1,1,1,1]);
 assert.deepEqual(tags.map(tag=>context.resourceCount(tag.id)),[2,2,1,1]);assert.equal(scans,2);
 context.favorites=[];context.countCache={};assert.deepEqual(tags.map(tag=>context.count(tag.id)),[0,0,0,0]);assert.equal(scans,3);
});
