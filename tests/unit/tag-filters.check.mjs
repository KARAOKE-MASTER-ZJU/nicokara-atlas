import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
function setup(tags,editMode=false,counts={}){const ctx=vm.createContext({tags,tracks:[{tagIds:Object.keys(counts)}],versions:[],videos:[],newCustomTagIds:[],editSnapshot:null,query:'',tagQuery:'',selected:[],editMode,batchMode:false,localStorage:{getItem:()=>null},ensureVocalTagDefinitions(){},ensureUploaderTagDefinitions(){},esc:String,norm:s=>s,searchTerms:()=>[],matchesSearchFields:()=>true,tag:id=>tags.find(t=>t.id===id),render(){},window:{}});vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);ctx.mockCount=id=>counts[id]||0;vm.runInContext('count=mockCount;resourceCount=mockCount',ctx);return ctx;}
test('catalog opens on the first populated dimension without overriding an explicit choice or an active search',()=>{
 const labels=[{id:'off',name:'Off Vocal',scope:'video'},{id:'performer-a',name:'Singer',scope:'songVersion'}];
 const ctx=setup(labels,false,{'performer-a':1,off:1});
 const renderPanel=()=>vm.runInContext('catalogFilterPanel(1)',ctx);
 assert.match(renderPanel(),/data-filter-dimension="performers" aria-selected="true"/);
 vm.runInContext("activeFilterDimension.catalog='series';catalogFilterDimensionChosen=true",ctx);
 assert.match(renderPanel(),/data-filter-dimension="series" aria-selected="true"/);
 vm.runInContext('catalogFilterDimensionChosen=false',ctx);
 for(const field of ['query','tagQuery']){
  ctx[field]='Singer';
  assert.match(renderPanel(),/data-filter-dimension="series" aria-selected="true"/);
  ctx[field]='';
 }
});
test('browsing retains custom grouping but orders by match count',()=>{const tags=[{id:'custom-a',name:'A',scope:'video',sidebarGroup:'我的分组',sidebarScope:'resource',sidebarOrder:1},{id:'custom-b',name:'B',scope:'video',sidebarGroup:'我的分组',sidebarScope:'resource',sidebarOrder:0}];const ctx=setup(tags,false,{'custom-a':8,'custom-b':1});vm.runInContext("activeFilterDimension.catalog='attributes'",ctx);const html=vm.runInContext('catalogFilterPanel(1)',ctx);assert.ok(html.includes('我的分组'));assert.ok(html.indexOf('data-tag="custom-a"')<html.indexOf('data-tag="custom-b"'));assert.equal((html.match(/data-tag=/g)||[]).length,2);});
test('editing keeps newly created tags and empty drop groups',()=>{const ctx=setup([{id:'custom-1',name:'自定义',scope:'custom'}],true);ctx.newCustomTagIds=['custom-1'];vm.runInContext("activeFilterDimension.catalog='attributes'",ctx);const html=vm.runInContext('catalogFilterPanel(1)',ctx);assert.ok(html.includes('data-drag-tag="custom-1"'));assert.ok(html.includes('data-edit-tag="custom-1"'));assert.ok(html.includes('拖动标签到这里'));});
test('save classification uses actual song and resource references',()=>{const ctx=vm.createContext({tags:[{id:'song'},{id:'video'},{id:'both'},{id:'new'}],tracks:[{tagIds:['song','both']}],versions:[],videos:[{tagIds:['video','both']}]});vm.runInContext(fs.readFileSync('src/app/library/library.js','utf8'),ctx);vm.runInContext('classifyLibraryTags()',ctx);assert.deepEqual(Array.from(ctx.tags,t=>t.sidebarScope),['song','resource','shared','shared']);assert.deepEqual(Array.from(ctx.tags,t=>t.scope),['track','video','custom','custom']);});

test('tag aliases match in library filtering and resource-search tag filtering',()=>{
 const tags=[{id:'custom-project',name:'正式名称',aliases:['别名','Alternate Name'],scope:'track',sidebarScope:'song'}],ctx=setup(tags,false,{'custom-project':1});
 ctx.norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'');ctx.tracks=[{id:'t',title:'歌曲',tagIds:['custom-project']}];ctx.versionsByTrack=new Map();
 vm.runInContext("activeFilterDimension.catalog='attributes'",ctx);ctx.tagQuery='别名';assert.ok(vm.runInContext('catalogFilterPanel(1)',ctx).includes('data-tag="custom-project"'));
 ctx.tagQuery='ALTERNATE';assert.ok(vm.runInContext('catalogFilterPanel(1)',ctx).includes('data-tag="custom-project"'));
 ctx.tagQuery='不匹配';assert.ok(!vm.runInContext('catalogFilterPanel(1)',ctx).includes('data-tag="custom-project"'));
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),ctx);
 vm.runInContext("resourceTagQuery='别名'",ctx);assert.ok(vm.runInContext('taskFilterPanel(resourceSearchResults())',ctx).includes('data-resource-filter="custom-project"'));
 vm.runInContext("resourceTagQuery='ALTERNATE'",ctx);assert.ok(vm.runInContext('taskFilterPanel(resourceSearchResults())',ctx).includes('data-resource-filter="custom-project"'));
});

test('edit mode respects saved tag order and marking mode ranks by count',()=>{
 const tags=[{id:'custom-low',name:'Low',sidebarOrder:0},{id:'custom-high',name:'High',sidebarOrder:9}],ctx=setup(tags,true,{'custom-low':1,'custom-high':8});ctx.batchMode=true;vm.runInContext("activeFilterDimension.catalog='attributes'",ctx);
 const html=vm.runInContext('catalogFilterPanel(1)',ctx);assert.ok(html.indexOf('data-tag="custom-high"')<html.indexOf('data-tag="custom-low"'));
 ctx.batchMode=false;const editing=vm.runInContext('catalogFilterPanel(1)',ctx);assert.ok(editing.indexOf('data-tag="custom-low"')<editing.indexOf('data-tag="custom-high"'));
});

test('editing keeps zero-count labels searchable and draggable until saving',()=>{
 const ctx=setup([{id:'unused',name:'Unused',scope:'track',userEdited:true,sidebarGroup:'自定义'}],true);
 vm.runInContext("activeFilterDimension.catalog='attributes'",ctx);const html=vm.runInContext('catalogFilterPanel(1)',ctx);assert.ok(html.includes('data-tag="unused"'));assert.ok(html.includes('data-drag-tag="unused"'));
});

test('catalog keeps vocal filters first in attributes and uploader filters in their own tab',()=>{
 const labels=[{id:'unrecorded',name:'未收录',scope:'track'},{id:'off',name:'Off Vocal',scope:'video'},{id:'uploader-1',name:'UP 1',scope:'video'}];
 const ctx=setup(labels,false,{unrecorded:1,off:1,'uploader-1':1});
 const panelFor=dimension=>vm.runInContext(`activeFilterDimension.catalog='${dimension}';catalogFilterPanel(1)`,ctx);
 const attributes=panelFor('attributes'),uploaders=panelFor('uploaders');
 assert.deepEqual([...attributes.matchAll(/data-label-group="([^"]+)"/g)].map(x=>x[1]),['人声','收录状态']);
 assert.doesNotMatch(attributes,/data-tag="uploader-1"/);
 assert.match(uploaders,/data-filter-dimension="uploaders" aria-selected="true"/);
 assert.match(uploaders,/data-tag="uploader-1"/);
 assert.doesNotMatch(uploaders,/data-tag="off"/);
});

test('uploader and attribute filters still require a resource to match every selected tag',()=>{
 const labels=['on','off','uploader-1','uploader-2'].map(id=>({id,name:id,scope:'video'}));
 const ctx=setup(labels);
 ctx.tracks=[{id:'song',title:'Song',tagIds:[]}];
 ctx.versionsByTrack=new Map([['song',[{id:'version',tagIds:[]}]]]);
 ctx.videosByVersion=new Map([['version',[
  {id:'first',title:'First',tagIds:['on','uploader-1']},
  {id:'second',title:'Second',tagIds:['off','uploader-2']}
 ]]]);
 const resourcesFor=chosen=>Array.from(vm.runInContext(`filterSongEntries(${JSON.stringify(chosen)}, '')`,ctx).flatMap(row=>row.versions.flatMap(version=>version.videos.map(video=>video.id))));
 assert.deepEqual(resourcesFor(['uploader-1']),['first']);
 assert.deepEqual(resourcesFor(['uploader-1','uploader-2']),[]);
 assert.deepEqual(resourcesFor(['on','off']),[]);
 assert.deepEqual(resourcesFor(['off','uploader-2']),['second']);
});
