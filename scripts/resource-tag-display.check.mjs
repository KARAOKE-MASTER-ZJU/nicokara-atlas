import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('resource labels show LIVE, vocal type and pending review without changing stored tags',()=>{
 const labels={live:'LIVE',on:'On Vocal',off:'Off Vocal','uploader-123':'UploaderTag','pending-review':'PendingTag','custom-test':'CustomTag'};
 const ctx=vm.createContext({AtlasKtv:{button:()=>''},esc:s=>String(s),tag:id=>({name:labels[id]}),editMode:false,selected:[]});
 vm.runInContext(fs.readFileSync('src/app/view.js','utf8'),ctx);
 ctx.video={id:'v',title:'Video',url:'https://example.com',platform:'Bilibili',tagIds:Object.keys(labels)};
 const old=JSON.stringify(ctx.video);
 for(const edit of [false,true]){
  ctx.editMode=edit;const html=vm.runInContext('videoRow(video)',ctx);
  assert.ok(html.includes('PendingTag'));assert.ok(html.includes('LIVE'));assert.ok(html.includes('On Vocal'));assert.ok(html.includes('Off Vocal'));
  for(const name of ['UploaderTag','CustomTag'])assert.ok(!html.includes(name));
 }
 assert.equal(JSON.stringify(ctx.video),old);
 ctx.selected=['uploader-123','custom-test'];
 const selectedHtml=vm.runInContext('videoRow(video)',ctx);
 assert.ok(selectedHtml.includes('UploaderTag'));assert.ok(selectedHtml.includes('CustomTag'));
 ctx.selected=[];assert.ok(!vm.runInContext('videoRow(video)',ctx).includes('CustomTag'));
 assert.equal(JSON.stringify(ctx.video),old);
});
test('selected song and singer labels appear only on their matching song',()=>{
 const ctx=vm.createContext({esc:String,selected:['project','performer-a'],tag:id=>({name:id})});
 vm.runInContext(fs.readFileSync('src/app/view.js','utf8'),ctx);
 assert.ok(vm.runInContext("selectedSongTags({tagIds:['project']},[{version:{tagIds:['performer-a']}}])",ctx).includes('performer-a'));
 assert.equal(vm.runInContext("selectedSongTags({tagIds:[]},[{version:{tagIds:['performer-b']}}])",ctx),'');
 ctx.selected=[];assert.equal(vm.runInContext("selectedSongTags({tagIds:['project']},[])",ctx),'');
});
