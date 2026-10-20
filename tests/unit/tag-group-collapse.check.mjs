import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
function setup(tags,editMode=false,counts={}){const ctx=vm.createContext({tags,tracks:[{tagIds:Object.keys(counts)}],versions:[],videos:[],newCustomTagIds:[],editSnapshot:null,tagQuery:'',selected:[],editMode,batchMode:false,localStorage:{getItem:()=>null},ensureVocalTagDefinitions(){},ensureUploaderTagDefinitions(){},esc:String,norm:s=>s,searchTerms:()=>[],matchesSearchFields:()=>true,tag:id=>tags.find(t=>t.id===id),render(){},window:{}});vm.runInContext(fs.readFileSync('src/app/core/view.js','utf8'),ctx);ctx.mockCount=id=>counts[id]||0;vm.runInContext('count=mockCount;resourceCount=mockCount',ctx);return ctx;}
test('groups paginate independently and retain ten tags per page',()=>{const ctx=setup(Array.from({length:15},(_,i)=>({id:'performer-'+i,name:'Singer '+i,scope:'songVersion'})),false,Object.fromEntries(Array.from({length:15},(_,i)=>['performer-'+i,1])));assert.equal((vm.runInContext('tagGroups()',ctx).match(/data-tag=/g)||[]).length,10);vm.runInContext("tagGroupPages.set('song:歌手/乐队',2)",ctx);assert.equal((vm.runInContext('tagGroups()',ctx).match(/data-tag=/g)||[]).length,5);});
test('browsing retains custom grouping but orders by match count',()=>{const tags=[{id:'custom-a',name:'A',scope:'video',sidebarGroup:'我的分组',sidebarScope:'resource',sidebarOrder:1},{id:'custom-b',name:'B',scope:'video',sidebarGroup:'我的分组',sidebarScope:'resource',sidebarOrder:0}];const ctx=setup(tags,false,{'custom-a':8,'custom-b':1});const html=vm.runInContext('tagGroups()',ctx);assert.ok(html.includes('我的分组'));assert.ok(html.indexOf('data-tag="custom-a"')<html.indexOf('data-tag="custom-b"'));assert.equal((html.match(/data-tag=/g)||[]).length,2);});
test('editing keeps newly created tags and empty drop groups',()=>{const ctx=setup([{id:'uploader-1',name:'UP',scope:'video'}],true);ctx.newCustomTagIds=['uploader-1'];const html=vm.runInContext('tagGroups()',ctx);assert.ok(html.includes('data-drag-tag="uploader-1"'));assert.ok(html.includes('data-edit-tag="uploader-1"'));assert.ok(html.includes('拖动标签到这里'));});
test('save classification uses actual song and resource references',()=>{const ctx=vm.createContext({tags:[{id:'song'},{id:'video'},{id:'both'},{id:'new'}],tracks:[{tagIds:['song','both']}],versions:[],videos:[{tagIds:['video','both']}]});vm.runInContext(fs.readFileSync('src/app/library/library.js','utf8'),ctx);vm.runInContext('classifyLibraryTags()',ctx);assert.deepEqual(Array.from(ctx.tags,t=>t.sidebarScope),['song','resource','shared','shared']);assert.deepEqual(Array.from(ctx.tags,t=>t.scope),['track','video','custom','custom']);});

test('tag aliases match in library filtering and resource-search tag filtering',()=>{
 const tags=[{id:'custom-project',name:'正式名称',aliases:['别名','Alternate Name'],scope:'track',sidebarScope:'song'}],ctx=setup(tags,false,{'custom-project':1});
 ctx.norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'');ctx.tracks=[{id:'t',title:'歌曲',tagIds:['custom-project']}];ctx.versionsByTrack=new Map();
 ctx.tagQuery='别名';assert.ok(vm.runInContext('tagGroups()',ctx).includes('data-tag="custom-project"'));
 ctx.tagQuery='ALTERNATE';assert.ok(vm.runInContext('tagGroups()',ctx).includes('data-tag="custom-project"'));
 ctx.tagQuery='不匹配';assert.ok(!vm.runInContext('tagGroups()',ctx).includes('data-tag="custom-project"'));
 vm.runInContext(fs.readFileSync('src/app/tasks/resource-search.js','utf8'),ctx);
 vm.runInContext("resourceTagQuery='别名'",ctx);assert.ok(vm.runInContext('resourceSearchFilters()',ctx).includes('data-resource-filter="custom-project"'));
 vm.runInContext("resourceTagQuery='ALTERNATE'",ctx);assert.ok(vm.runInContext('resourceSearchFilters()',ctx).includes('data-resource-filter="custom-project"'));
});

test('marking mode orders labels by count even while editing and manual order exists',()=>{
 const tags=[{id:'custom-low',name:'Low',sidebarOrder:0},{id:'custom-high',name:'High',sidebarOrder:9}],ctx=setup(tags,true,{'custom-low':1,'custom-high':8});ctx.batchMode=true;
 const html=vm.runInContext('tagGroups()',ctx);assert.ok(html.indexOf('data-tag="custom-high"')<html.indexOf('data-tag="custom-low"'));
 ctx.batchMode=false;const editing=vm.runInContext('tagGroups()',ctx);assert.ok(editing.indexOf('data-tag="custom-high"')<editing.indexOf('data-tag="custom-low"'));
});

test('editing keeps zero-count labels searchable and draggable until saving',()=>{
 const ctx=setup([{id:'unused',name:'Unused',scope:'track',userEdited:true,sidebarGroup:'自定义'}],true);
 const html=vm.runInContext('tagGroups()',ctx);assert.ok(html.includes('data-tag="unused"'));assert.ok(html.includes('data-drag-tag="unused"'));
});
