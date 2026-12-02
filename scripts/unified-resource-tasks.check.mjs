import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
function fixture(){
 const c=vm.createContext({tracks:[{id:'a',title:'A'},{id:'b',title:'B'}],versionsByTrack:new Map([['a',[{id:'va'}]],['b',[{id:'vb'}]]]),videosByVersion:new Map([['va',[{id:'1',title:'Resource one',url:'https://example.com/1'},{id:'2',title:'Resource two',url:'https://example.com/2'}]],['vb',[{id:'3',title:'Resource three',url:'https://example.com/3'}]]]),esc:s=>String(s).replaceAll('<','&lt;')});
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),c);
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),c);return c;
}
test('songs and individual resources resolve to deduplicated task targets',()=>{
 const c=fixture();
 vm.runInContext("resourceSearchSelection.add('a');resourceTaskVideoSelection.add('2');resourceTaskVideoSelection.add('3')",c);
 assert.equal(vm.runInContext('taskSelectedVideoIds().sort().join()',c),'1,2,3');
 assert.equal(vm.runInContext('taskSelectedTrackIds().sort().join()',c),'a,b');
 vm.runInContext("toggleTaskVideo('1',false)",c);
 assert.equal(vm.runInContext("resourceSearchSelection.has('a')",c),false);
 assert.equal(vm.runInContext('taskSelectedVideoIds().sort().join()',c),'2,3');
 assert.equal(vm.runInContext('taskSelectedTrackIds().sort().join()',c),'a,b');
 vm.runInContext("toggleTaskVideo('2',false)",c);
 assert.equal(vm.runInContext('taskSelectedTrackIds().join()',c),'b');
});
test('expanded resource controls escape titles and report song selection',()=>{
 const c=fixture();vm.runInContext("resourceTaskExpanded.add('a');resourceSearchSelection.add('a')",c);
 const markup=vm.runInContext('taskSongMarkup(tracks[0])',c);
 assert.match(markup,/data-task-expand="a" aria-expanded="true"/);
 assert.match(markup,/data-task-video="1" checked/);
 assert.match(markup,/data-task-video="2" checked/);
});
test('retired original-artist endpoints are no longer registered',async()=>{
 const {createApi}=await import('../server/http/api.mjs');
 const api=createApi({query(){throw Error('Removed routes must not query');}});
 for(const path of ['netease-originals','qq-originals'])assert.equal(await api(new Request('https://atlas.test/api/'+path,{method:'POST'})),null);
});
