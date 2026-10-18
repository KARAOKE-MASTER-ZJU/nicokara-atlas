import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {exactHomonymGroups} from '../../scripts/maintenance/exact-homonyms.mjs';
test('strict same-title matching preserves case punctuation whitespace and Unicode distinctions',()=>{
 const titles=['ALIVE','ALIVE','Alive','alive','A!','A！','A! ',' A!','A?','A','é','e\u0301'];
 const tracks=titles.map((title,i)=>({id:String(i),title}));
 assert.deepEqual(exactHomonymGroups(tracks).map(g=>({title:g.title,ids:g.tracks.map(t=>t.id)})),[{title:'ALIVE',ids:['0','1']}]);
 assert.deepEqual(tracks.map(t=>t.title),titles);
});
test('same-title song label is visible as a passive badge without prior filter selection',()=>{
 const ctx=vm.createContext({esc:String,tag:id=>id==='audit-exact-same-title'?{name:'同名歌曲'}:{name:id},selected:[]});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);
 ctx.track={tagIds:['audit-exact-same-title','project']};const before=JSON.stringify(ctx.track);
 const html=vm.runInContext('selectedSongTags(track, [])',ctx);
 assert.ok(html.includes('同名歌曲'));assert.ok(!html.includes('data-filter-tag="audit-exact-same-title"'));assert.ok(!html.includes('project'));assert.equal(JSON.stringify(ctx.track),before);
 ctx.track={tagIds:['project']};assert.equal(vm.runInContext('selectedSongTags(track, [])',ctx),'');
});
