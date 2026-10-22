import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const labels={live:'LIVE',on:'On Vocal',off:'Off Vocal','uploader-123':'UploaderTag','pending-review':'PendingTag','custom-test':'CustomTag'};
test('Bandori cover singers are annotated without relabeling originals or mutating credits',()=>{
 const ctx=setup(),cover={tagIds:['bandori-cover']};
 ctx.tag=id=>({name:({'performer-band':'Roselia','performer-original':'原唱歌手'})[id]||id});
 const versions=[{displayName:'MyGO!!!!!',tagIds:[]},{displayName:'原唱歌手',tagIds:[]}];
 const before=JSON.stringify(versions);
 assert.equal(ctx.singerDisplay(versions,cover).full,'原唱歌手　　MyGO!!!!! cover');
 assert.equal(ctx.singerDisplay(versions,{tagIds:['metadata-project:bang-dream']}).full,'MyGO!!!!!、原唱歌手');
 assert.equal(ctx.singerDisplay([{displayName:'MyGO!!!!! cover'}],cover).full,'MyGO!!!!! cover');
 assert.equal(ctx.singerDisplay([{displayName:'高松 燈',bandoriCoverSource:{versionId:'alternate'}}],cover).full,'高松 燈 cover');
 assert.equal(ctx.singerDisplay([{displayName:'ハロー、ハッピーワールド！'}],cover).full,'ハロー、ハッピーワールド！ cover');
 assert.equal(ctx.singerDisplay([{displayName:'Roselia × 原唱歌手',tagIds:['performer-band','performer-original']}],cover).full,'原唱歌手　　Roselia cover');
 assert.equal(ctx.singerDisplay([{displayName:'初音ミク、 一二三'},{displayName:'MyGO!!!!!',bandoriCoverSource:{versionId:'source'}}],cover).short,'初音ミク、一二三　　MyGO!!!!! cover');
 assert.equal(ctx.singerDisplay([{displayName:'初音ミク、一二三',tagIds:[],bandoriCoverCredits:[{performerNames:['MyGO!!!!!']}]}],cover).full,'初音ミク、一二三　　MyGO!!!!! cover');
 assert.equal(JSON.stringify(versions),before);
});
function setup(){const ctx=vm.createContext({currentUser:'',versions:[],AtlasKtv:{button:()=>''},esc:String,tag:id=>({name:labels[id]||id}),editMode:false,selected:[]});vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);return ctx;}
test('browsing shows vocal labels; editing exposes editable metadata without changing stored tags',()=>{
 const ctx=setup();ctx.video={id:'v',title:'Video',url:'https://example.com',tagIds:Object.keys(labels)};
 const before=JSON.stringify(ctx.video),browse=vm.runInContext('videoRow(video)',ctx);
 for(const name of ['On Vocal','Off Vocal'])assert.ok(browse.includes(name));
 for(const name of ['LIVE','PendingTag','UploaderTag','CustomTag'])assert.ok(!browse.includes(name));
 ctx.editMode=true;const edit=vm.runInContext('videoRow(video)',ctx);
 for(const name of ['LIVE','PendingTag','On Vocal','Off Vocal','CustomTag'])assert.ok(edit.includes(name));
 assert.ok(!edit.includes('UploaderTag'));assert.equal(JSON.stringify(ctx.video),before);
});
test('song badges retain vocal status and same-title warnings without repeating singer/project tags',()=>{
 const ctx=setup();ctx.selected=['project','performer-a'];
 assert.equal(ctx.selectedSongTags({tagIds:['project']},[{version:{tagIds:['performer-a']}}]),'');
 assert.match(ctx.selectedSongTags({tagIds:['on']},[]),/On Vocal/);
 assert.match(ctx.selectedSongTags({tagIds:['audit-exact-same-title']},[]),/audit-exact-same-title/);
});
