import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function setup() {
 const tags=[{id:'off',name:'Off Vocal',scope:'video'},{id:'custom-a',name:'Alpha',scope:'custom'},{id:'custom-b',name:'Beta',scope:'custom'},{id:'performer-band',name:'Band',aliases:['乐队'],scope:'songVersion'},{id:'custom-hidden',name:'Hidden Name',aliases:['别名'],scope:'custom'}];
 const track={id:'song',title:'Song Name',aliases:['Alternate'],tagIds:[]},version={id:'version',displayName:'Band',tagIds:['performer-band']};
 const videos=[{id:'a',title:'Needle',tagIds:['custom-a']},{id:'b',title:'Other',tagIds:['off','custom-b']}];
 const c=vm.createContext({tags,tracks:[track],versionsByTrack:new Map([['song',[version]]]),videosByVersion:new Map([['version',videos]]),tagsById:new Map(tags.map(t=>[t.id,t])),searchTextByVersion:new Map(),filterResultCache:new Map(),tagTrackCounts:new Map(),tagResourceCounts:new Map(),selected:[],query:'',tagQuery:'',editMode:false,page:'library',countCache:{},favorites:[],ensureVocalTagDefinitions(){},ensureUploaderTagDefinitions(){},localStorage:{getItem:()=>null},esc:String});
 c.tag=id=>tags.find(t=>t.id===id);
 const state=fs.readFileSync('src/app/core/state.js','utf8');
 vm.runInContext(state.slice(state.indexOf('const norm ='),state.indexOf('\n',state.indexOf('const norm ='))),c);
 vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),c);
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),c);
 return c;
}
test('task song filters share library version matching, custom placement and contextual counts',()=>{
 const c=setup();
 c.tags.push({id:'project',name:'Project',scope:'track',sidebarScope:'song',sidebarGroup:'自定企划'},
  {id:'performer-other',name:'Other',scope:'songVersion'},
  {id:'custom-song',name:'Song custom',scope:'custom',sidebarScope:'song',sidebarGroup:'自定企划'},
  {id:'retired',name:'Retired',scope:'track',sidebarScope:'song',sidebarGroup:'已删除'},
  {id:'settings-sidebar-groups',deletedGroups:{song:['已删除']}},
  {id:'merged',name:'Merged',scope:'track',mergedInto:'project'});
 c.tracks[0].tagIds=['project','custom-song','retired','merged'];
 c.versionsByTrack.get('song').push({id:'other-version',tagIds:['performer-other']});
 c.videosByVersion.get('version').push({id:'unavailable',title:'Song unavailable',available:false,tagIds:[]});
 c.tracks.push({id:'empty',title:'Song empty',tagIds:['project']});
 vm.runInContext("resourceSearchTags.add('project');resourceSearchTags.add('performer-band');resourceSearchQuery='Song'",c);
 c.selected=['project','performer-band'];c.query='Song';
 assert.equal(vm.runInContext('resourceSearchMatches().map(t=>t.id).join()',c),vm.runInContext('filter().map(row=>row.track.id).join()',c));
 assert.equal(vm.runInContext('resourceFilterCounts().songs.get("performer-band")',c),1);
 assert.equal(vm.runInContext('resourceFilterCounts().resources.get("performer-band")',c),2);
 assert.equal(vm.runInContext('resourceFilterCounts().songs.get("performer-other")||0',c),0);
 const html=vm.runInContext('taskFilterPanel(resourceSearchResults())',c);
 assert.match(html,/data-label-group="自定企划"/);assert.match(html,/data-label-group="其他标签"/);assert.match(html,/1 \/ 2<\/small>/);
 assert.doesNotMatch(html,/data-resource-filter="merged"|data-resource-filter="off"|data-label-group="已删除"/);
 vm.runInContext("resourceSearchTags.add('performer-other')",c);
 c.selected.push('performer-other');assert.equal(vm.runInContext('resourceSearchMatches().length',c),1);assert.equal(vm.runInContext('filter()[0].versions.length',c),2);
 vm.runInContext("resourceSearchTags.clear();resourceSearchTags.add('custom-song')",c);
 assert.equal(vm.runInContext('resourceSearchMatches().map(t=>t.id).join()',c),'song');
 vm.runInContext("resourceSearchTags.clear();resourceSearchTags.add('project')",c);
 assert.equal(vm.runInContext('resourceSearchMatches().length',c),2);
});
test('editing can search zero-count tags by aliases and fullwidth terms',()=>{
 const c=setup();c.editMode=true;c.batchMode=false;c.query='missing';c.tagQuery=' 别名 ';vm.runInContext("activeFilterDimension.catalog='attributes'",c);
 assert.match(vm.runInContext('catalogFilterPanel(0)',c),/Hidden Name/);
 c.tagQuery=' ＨＩＤＤＥＮ　ｎａｍｅ ';
 assert.match(vm.runInContext('catalogFilterPanel(0)',c),/Hidden Name/);
 assert.equal(vm.runInContext('filter().length',c),0);
});
test('title search preserves resource and custom tag filters',()=>{
 const c=setup();c.query='Song';c.selected=['off'];
 assert.equal(vm.runInContext('filter()[0].versions[0].videos[0].id',c),'b');
 c.query='';c.selected=['custom-a','custom-b'];assert.equal(vm.runInContext('filter().length',c),0);
 c.query='Song';c.selected=['custom-a'];assert.equal(vm.runInContext('filter()[0].versions[0].videos[0].id',c),'a');
});
test('library and task search match song and resource titles',()=>{
 const c=setup();c.query=' ＮＡＭＥ　ｓｏｎｇ ';vm.runInContext('resourceSearchQuery=query',c);
 assert.equal(vm.runInContext('filter().length',c),1);
 assert.equal(vm.runInContext('resourceSearchMatches().length',c),1);
 for(const value of ['Band','乐队','Alternate','Needle','off','song']) {
  c.query=value;vm.runInContext('resourceSearchQuery=query;filterResultCache.clear()',c);
  const expected=value==='song'?1:0;
  assert.equal(vm.runInContext('filter().length',c),value==='Needle'?1:expected,value);
  assert.equal(vm.runInContext('resourceSearchMatches().length',c),value==='Needle'?1:expected,value);
 }
});
test('resource title search returns matching resources and respects resource filters',()=>{
 const c=setup();c.query='ＮＥＥＤＬＥ';assert.equal(vm.runInContext('filter()[0].versions[0].videos.map(v=>v.id).join()',c),'a');
 c.selected=['off'];assert.equal(vm.runInContext('filter().length',c),0);
 c.selected=[];c.query='Song Needle';assert.equal(vm.runInContext('filter().length',c),1);
 c.query='Needle Other';assert.equal(vm.runInContext('filter().length',c),0);
});
test('song relevance ranks exact, prefix, substring and scattered terms consistently',()=>{
 const c=setup();
 const titles=['The Song Name Extended','Song long Name','Song Name Extended','Song Name','Song Name','Other'];
 c.tracks=titles.map((title,i)=>({id:String(i),title,tagIds:[]}));
 c.versionsByTrack=new Map(c.tracks.map(t=>[t.id,[{id:'v'+t.id,tagIds:[]}]]));
 c.query='Ｓｏｎｇ　Ｎａｍｅ';vm.runInContext('resourceSearchQuery=query',c);
 assert.equal(vm.runInContext('filter().map(r=>r.track.id).join()',c),'3,4,2,0,1');
 assert.equal(vm.runInContext('resourceSearchMatches().map(t=>t.id).join()',c),'3,4,2,0,1');
 c.query='';vm.runInContext("resourceSearchQuery='';",c);
 assert.equal(vm.runInContext('filter().map(r=>r.track.id).join()',c),'0,1,2,3,4,5');
 assert.equal(vm.runInContext('resourceSearchMatches().map(t=>t.id).join()',c),'0,1,2,3,4,5');
});
test('batched tag counts equal independent filtering and reuse one result traversal',()=>{
 const c=setup();
 for(const chosen of [[],['off'],['custom-a'],['performer-band'],['custom-a','off']]) {
  c.selected=chosen;c.query='song';c.countCache={};
  for(const tag of c.tags) {
   const expected=vm.runInContext(`filter(${JSON.stringify([...chosen.filter(id=>id!==tag.id),tag.id])}).length`,c);
   assert.equal(vm.runInContext(`count(${JSON.stringify(tag.id)})`,c),expected,chosen.join()+':'+tag.id);
  }
 }
 c.selected=[];c.countCache={};vm.runInContext('filterResultCache.clear();count("off");',c);
 assert.equal(vm.runInContext('filterResultCache.size',c),1);
 vm.runInContext('tags.forEach(t=>count(t.id));',c);
 assert.equal(vm.runInContext('filterResultCache.size',c),1);
});

