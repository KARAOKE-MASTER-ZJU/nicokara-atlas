import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('audit resource tags are visible as passive badges in browsing view without changing resource data',()=>{
 const labels={'audit-pending-delete':'待删除','audit-pending-recheck':'待复核',on:'On Vocal','uploader-12':'Uploader','custom-other':'Other'};
 const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:()=>''},esc:String,tag:id=>({name:labels[id]}),editMode:false,selected:[]});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);
 for(const id of ['audit-pending-delete','audit-pending-recheck']){
  ctx.video={id:'v',title:'Video',url:'https://example.com',platform:'Bilibili',tagIds:[id,'on','uploader-12','custom-other']};
  const before=JSON.stringify(ctx.video),html=vm.runInContext('videoRow(video)',ctx);
  assert.ok(!html.includes(`data-filter-tag="${id}"`));assert.ok(html.includes(labels[id]));assert.ok(html.includes('On Vocal'));
  assert.ok(!html.includes('Uploader'));assert.ok(!html.includes('Other'));assert.equal(JSON.stringify(ctx.video),before);
 }
 ctx.video.tagIds=['on'];const html=vm.runInContext('videoRow(video)',ctx);assert.ok(!html.includes('待删除'));assert.ok(!html.includes('待复核'));
});
