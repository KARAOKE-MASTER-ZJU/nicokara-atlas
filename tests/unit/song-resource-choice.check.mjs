import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('song click and ordering select the same On Vocal, otherwise first resource',()=>{
 const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:v=>`data-ktv-video="${v.id}"`},esc:s=>String(s),versionsByTrack:new Map(),tags:[],expandedVideos:[],favorites:[],editMode:false,batchMode:false});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);
 ctx.entry={track:{id:'t',title:'Song',tagIds:[]},versions:[{version:{displayName:'Band'},videos:[{id:'first',url:'https://first',tagIds:['off']},{id:'second',url:'https://second',tagIds:['on']}]}]};
 for(const url of ['https://second','https://first']){
  const html=vm.runInContext('card(entry)',ctx);
  assert.ok(html.includes(`class="song-play-link" href="${url}"`));assert.ok(html.includes(`data-ktv-video="${url==='https://second'?'second':'first'}"`));
  ctx.entry.versions[0].videos[1].tagIds=[];
 }
 ctx.entry.versions[0].videos=[];assert.ok(!vm.runInContext('card(entry)',ctx).includes('song-play-link'));
});
