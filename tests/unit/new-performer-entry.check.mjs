import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function app(){const c=vm.createContext({window:{},tags:[],tracks:[],versions:[],videos:[],norm:s=>String(s).trim().toLowerCase(),rebuildIndexes(){},persistLibrary(){}});c.importReviewData=()=>({tags:c.tags,tracks:c.tracks,versions:c.versions,videos:c.videos});for(const p of ['src/app/imports/import-review.js','src/app/imports/recording.js'])vm.runInContext(fs.readFileSync(p,'utf8'),c);return c;}
test('only Japanese comma splits singers, ignores empty entries and removes duplicates',()=>{
 const c=app();assert.equal(vm.runInContext("JSON.stringify(parseNewPerformers(' 歌手A 、 、歌手B、歌手A '))",c),'["歌手A","歌手B"]');
 for(const name of ['A×B','A & B','A,B','A*B']){c.name=name;assert.equal(vm.runInContext('parseNewPerformers(name).length',c),1);}
});
test('single-song entry keeps one version with two independent singer tags, without retagging old records',()=>{
 const c=app();c.tags.push({id:'performer-legacy',name:'A、B',scope:'songVersion'});c.tracks.push({id:'old',title:'Old',aliases:[],tagIds:[]});c.versions.push({id:'old-v',trackId:'old',displayName:'A、B',tagIds:['performer-legacy'],note:''});
 const before=JSON.stringify(c.versions[0]);vm.runInContext("addSongsToLibrary([{title:'New',performer:' A 、 B 、A '}])",c);
 assert.equal(c.versions.length,2);assert.equal(c.versions[1].displayName,'A、B');assert.equal(c.versions[1].tagIds.length,2);assert.equal(JSON.stringify(c.versions[0]),before);
 assert.deepEqual(Array.from(c.versions[1].tagIds,id=>c.tags.find(t=>t.id===id).name),['A','B']);
});
test('CSV entry uses the same parser and empty singers reuse the placeholder',()=>{
 const c=app();vm.runInContext("addSongsToLibrary(parseSongCsv('歌名,歌手/乐队\\n合唱,A、B\\n组合,A×B'))",c);
 assert.equal(c.versions[0].tagIds.length,2);assert.equal(c.versions[1].tagIds.length,1);
 vm.runInContext("addSongsToLibrary(parseSongCsv('歌名,歌手/乐队\\n未填,\\n未填2'))",c);
 assert.equal(c.tracks.length,4);assert.equal(c.versions[2].displayName,'');assert.equal(c.versions[3].displayName,'');
 assert.equal(JSON.stringify(c.versions[2].tagIds),'["performer-unadded"]');assert.equal(c.tags.filter(t=>t.id==='performer-unadded').length,1);
});

test('four-column CSV saves optional project and group tags at song level and reuses aliases',()=>{
 const c=app();c.tags.push({id:'p',name:'Project',aliases:['企划别名'],scope:'track',category:'企划'},{id:'g',name:'Group',scope:'track',category:'シリーズ'});
 c.csv='\uFEFF歌曲名称,歌手/乐队,企划,组合\r\n完整,A、B,企划别名、Project、新企划,Group、新组合\r\n空标签,,,,\r\n旧两列,A\r\n"带,逗号",,"项目,名称",\r\n,,忽略企划,忽略组合';
 vm.runInContext('addSongsToLibrary(parseSongCsv(csv))',c);
 assert.equal(c.tracks.length,4);
 assert.deepEqual(Array.from(c.tracks[0].tagIds,id=>c.tags.find(t=>t.id===id).name),['新录入的歌曲','Project','新企划','Group','新组合']);
 assert.ok(c.tracks[0].tagIds.every(id=>c.tags.find(t=>t.id===id).scope==='track'));
 assert.equal(c.versions[0].tagIds.length,2);
 for(const i of [1,2])assert.equal(JSON.stringify(c.tracks[i].tagIds),'["new-recorded-song"]');
 assert.equal(c.tracks[3].title,'带,逗号');assert.equal(c.tags.find(t=>t.name==='项目,名称').category,'企划');
 assert.ok(!c.tags.some(t=>t.name==='忽略企划'||t.name==='忽略组合'));
});
