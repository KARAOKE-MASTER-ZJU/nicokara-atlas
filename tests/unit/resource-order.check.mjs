import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('resource display orders weights across versions, leaves ties stable and does not mutate records',()=>{
 const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:v=>`data-ktv-video="${v.id}"`},esc:s=>String(s),versionsByTrack:new Map(),tags:[],expandedVideos:['t'],favorites:[],editMode:false,batchMode:false,tag:id=>({name:id})});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);
 const v=(id,priority,tagIds=[])=>({id,priority,weightMetadata:priority===undefined?undefined:{version:'favorites-time365-collection5-v1',favorites:priority,publishedDate:Math.floor(Date.now()/1000),songCount:1},tagIds,url:`https://${id}`,title:id,platform:'Bilibili'});
 ctx.entry={track:{id:'t',title:'Song',tagIds:[]},versions:[{version:{displayName:'Band'},videos:[v('low',1,['on']),v('zero',undefined)]},{version:{displayName:'Band'},videos:[v('high',100,['off']),v('beston',50,['on']),v('tie',1,['on'])]}]};
 const before=JSON.stringify(ctx.entry),html=vm.runInContext('card(entry)',ctx);
 let previous=-1;for(const id of ['high','beston','low','tie','zero']){const index=html.indexOf(`data-resource-id="${id}"`);assert.ok(index>previous);previous=index;}
 assert.ok(html.includes('data-ktv-video="beston"'));
 assert.equal(JSON.stringify(ctx.entry),before);
});
