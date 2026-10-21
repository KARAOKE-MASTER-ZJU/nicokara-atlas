import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const state=fs.readFileSync('src/app/core/state.js','utf8');
const view=fs.readFileSync('src/app/core/view.js','utf8');
function setup(){
 const c=vm.createContext({currentUser:'',window:{},tags:[{id:'metadata-project:idolmaster',name:'偶像大师',scope:'track'},{id:'singer',name:'歌手',scope:'songVersion'},{id:'on',name:'On Vocal',scope:'video'},{id:'custom-a',name:'Custom',scope:'custom'}],tracks:[{id:'a',title:'Song A',aliases:[],tagIds:['metadata-project:idolmaster']},{id:'b',title:'Song B',tagIds:[]}],versions:[{id:'av',trackId:'a',displayName:'Singer',tagIds:['singer']},{id:'bv',trackId:'b',displayName:'Singer',tagIds:[]}],videos:[{id:'one',songVersionId:'av',title:'First',url:'https://example.com/1',tagIds:['on','custom-a']},{id:'two',songVersionId:'av',title:'Second',tagIds:['on']}],selected:[],query:'',page:'library',favorites:[],countCache:{},norm:s=>s.normalize('NFKC').toLowerCase(),tag:id=>c.tags.find(t=>t.id===id),esc:String});
 vm.runInContext(fs.readFileSync('src/app/library/library.js','utf8').slice(fs.readFileSync('src/app/library/library.js','utf8').indexOf('function resolveMergedTagReferences')),c);
 vm.runInContext(state.slice(state.indexOf('let versionsByTrack'),state.indexOf('function cleanupUnusedTags')),c);
 vm.runInContext('rebuildIndexes()',c);vm.runInContext(view,c);return c;
}
test('empty search skips text construction and counts each song once',()=>{
 const c=setup();assert.equal(vm.runInContext('filter().length',c),2);
 assert.equal(vm.runInContext('searchTextByVersion.size',c),0);
 for(const id of c.tags.map(t=>t.id))assert.equal(vm.runInContext(`count(${JSON.stringify(id)})`,c),vm.runInContext(`filter([${JSON.stringify(id)}]).length`,c));
 assert.equal(vm.runInContext('count("on")',c),1);
});
test('title search results reuse caches; edits invalidate results',()=>{
 const c=setup();c.query='Song A';assert.equal(vm.runInContext('filter().length',c),1);
 assert.equal(vm.runInContext('filter() === filter()',c),true);
 c.tracks[0].title='Replaced';vm.runInContext('rebuildIndexes()',c);
 assert.equal(vm.runInContext('filter().length',c),0);
 c.query='Replaced';assert.equal(vm.runInContext('filter().length',c),1);
 c.selected=['on'];assert.equal(vm.runInContext('filter()[0].versions[0].videos.length',c),2);
 c.query='';c.selected=['custom-a'];assert.equal(vm.runInContext('filter().length',c),1);
});
test('project labels retain IDs and clear removed aliases',()=>{
 const c=setup();assert.equal(c.tags[0].name,'アイドルマスター');assert.equal(c.tracks[0].tagIds[0],'metadata-project:idolmaster');
 assert.deepEqual(Array.from(c.tags[0].aliases),[]);
 c.tags[0].aliases=['偶像大师','偶像大師'];vm.runInContext('rebuildIndexes()',c);
 assert.deepEqual(Array.from(c.tags[0].aliases),[]);
 for(const q of ['偶像大师','アイドルマスター']){c.query=q;assert.equal(vm.runInContext('filter().length',c),0);}
 c.query='';c.selected=['metadata-project:idolmaster'];assert.equal(vm.runInContext('filter().length',c),1);
});
test('IME debounce waits for composition, coalesces input and ignores detached nodes',()=>{
 const handlers={},timers=new Map(),commits=[];let next=0;
 const input={value:'',id:'search',isConnected:true,addEventListener:(name,fn)=>handlers[name]=fn};
 const c=vm.createContext({currentUser:'',versions:[],setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id),songPage:4});
 const source=fs.readFileSync('src/app/core/interactions.js','utf8');vm.runInContext(source.slice(source.indexOf('function bindImeSearch'),source.indexOf('function exitBatchSelection')),c);
 c.bindImeSearch(input,v=>commits.push(v));handlers.compositionstart();input.value='偶';handlers.input({isComposing:true});assert.equal(timers.size,0);
 input.value='偶像';handlers.compositionend();input.value='偶像大师';handlers.input({isComposing:false});assert.equal(timers.size,1);
 [...timers.values()][0]();assert.deepEqual(commits,['偶像大师']);assert.equal(c.songPage,1);
 input.value='other';handlers.input({});input.isConnected=false;[...timers.values()][0]();assert.equal(commits.length,1);
});
test('resource toggling preserves the shell and only replaces requested cards',()=>{
 const c=setup();let replacements=0,fullRenders=0;
 const cardNode={set outerHTML(value){assert.match(value,/Song A/);replacements++;}};
 const button={dataset:{toggleResources:'a'},closest:()=>cardNode};
 Object.assign(c,{AtlasKtv:{bind(){},button(){return "";}},bindBilibiliAppLinks(){},editMode:false,batchMode:false,expandedVideos:['a'],root:{querySelectorAll:selector=>selector==='[data-toggle-resources]'?[button]:[],querySelector:()=>null},document:{querySelector:()=>null,querySelectorAll:()=>[]},favorites:[]});
 c.bindCardClickSelection=()=>{};c.render=()=>fullRenders++;c.refreshResourceCards(['a']);assert.equal(replacements,1);assert.equal(fullRenders,0);
});
test('normal card and resource backgrounds do not forward clicks to links',()=>{
 const source=fs.readFileSync('src/app/core/interactions.js','utf8');
 const card={onclick:null,querySelector(){throw Error('Background must not navigate');},classList:{add(){throw Error('Background must not be clickable');}}};
 const row={onclick:null,querySelector:card.querySelector};
 const c=vm.createContext({currentUser:'',versions:[],editMode:false,batchMode:false,document:{querySelectorAll:s=>s==='[data-filter-tag]'?[]:s==='.track-card'?[card]:[row]}});
 vm.runInContext(source.slice(source.indexOf('function bindCardClickSelection()'),source.indexOf('function bind()')),c);
 c.bindCardClickSelection();assert.equal(card.onclick,null);assert.equal(row.onclick,null);
 c.editMode=true;c.bindCardClickSelection();assert.equal(row.onclick,null);
 c.batchMode=true;c.bindCardClickSelection();assert.equal(card.onclick,null);assert.equal(row.onclick,null);
});

test('paired tag statistics inherit song and version tags, exclude unavailable resources and invalidate on edits',()=>{
 const c=setup();
 assert.equal(vm.runInContext('resourceCount("metadata-project:idolmaster")',c),2);
 assert.equal(vm.runInContext('resourceCount("singer")',c),2);
 assert.equal(vm.runInContext('resourceCount("on")',c),2);
 c.videos[1].available=false;vm.runInContext('rebuildIndexes()',c);
 for(const id of ['metadata-project:idolmaster','singer','on','custom-a']){
  assert.equal(vm.runInContext(`count(${JSON.stringify(id)})`,c),1);
  assert.equal(vm.runInContext(`resourceCount(${JSON.stringify(id)})`,c),1);
 }
 c.query='Song A';c.countCache={};const original=c.filter;let scans=0;c.filter=(...args)=>{scans++;return original(...args);};
 for(let repeat=0;repeat<10;repeat++)for(const id of c.tags.map(t=>t.id)){c.count(id);c.resourceCount(id);}
 assert.equal(scans,1);
 c.editMode=false;
 assert.match(vm.runInContext('chip("on")',c),/1 \/ 1/);
});
