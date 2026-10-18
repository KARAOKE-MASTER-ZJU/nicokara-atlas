import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {originalCandidates,createOriginalLookup} from './netease-originals.mjs';
import {createApi} from '../http/api.mjs';
const artist=(id,name)=>({id,name});
const song=(id,name,artists,flag=1)=>({id,name,ar:artists,originCoverType:flag,al:{name:'Album'}});
test('unknown performers never become original singers; homonyms remain selectable conflicts',()=>{
 const r=originalCandidates('Alchemy',[],[song(1,'Alchemy',[artist(1,'Girls Dead Monster')]),song(2,'Alchemy',[artist(2,'STARSET')]),song(3,'Alchemy',[artist(3,'Unknown')],0)]);
 assert.equal(r.status,'conflict');assert.equal(r.candidates.length,2);
});
test('cover link and original label deduplicate by full artist group; version differences are exposed',()=>{
 const cover={...song(3,'secret base',[artist(3,'Band')],2),originSongSimpleData:{songId:9,name:'secret base (10 years after Ver.)',artists:[artist(4,'A'),artist(5,'B')]}};
 const r=originalCandidates('secret base',[],[song(1,'secret base',[artist(1,'ZONE')]),cover]);
 assert.equal(r.candidates.length,2);assert.deepEqual(r.candidates[0].artists.map(a=>a.name),['A','B']);assert.equal(r.candidates[0].evidence[0].versionDifference,true);
 const duplicate=originalCandidates('X',[],[song(1,'X',[artist(1,'A'),artist(2,'B')]),song(2,'X',[artist(2,'B'),artist(1,'A')])]);assert.equal(duplicate.candidates.length,1);
});
test('search aliases are accepted without promoting unrelated or instrumental names',()=>{
 const r=originalCandidates('Original',['Alias'],[song(1,'Alias',[artist(1,'A')]),song(2,'Original (Instrumental)',[artist(2,'B')]),song(3,'Other',[artist(3,'C')])]);assert.equal(r.candidates.length,1);assert.equal(r.candidates[0].artists[0].name,'A');
});
test('lookup caches and coalesces requests and permits retry after upstream failures',async()=>{
 let calls=0,fail=true;
 const api={cloudsearch:async()=>{calls++;if(fail)throw Error('down');return {body:{code:200,result:{songs:[{id:1}]}}};},song_detail:async()=>({body:{code:200,songs:[song(1,'X',[artist(1,'A')])]}})};
 const lookup=createOriginalLookup({loadApi:async()=>({default:api})});await assert.rejects(lookup('X'),{status:502});fail=false;
 const [a,b]=await Promise.all([lookup('X'),lookup('X')]);assert.deepEqual(a,b);await lookup('X');assert.equal(calls,2);
});
test('API validates inputs, returns conflicts and never touches database in public-edit lookup',async()=>{
 let calls=0;
 const pool={query:sql=>{if(sql.includes('JOIN profiles'))return {rows:[{id:'u',username:'User'}]};throw Error('Unexpected DB mutation');}};
 const api=createApi(pool,{allowPublicEdit:true,originalLookup:async()=>{calls++;return {status:'conflict',candidates:[{},{}]};}});
 const request=input=>new Request('https://atlas.test/api/netease-originals',{method:'POST',headers:{'Content-Type':'application/json',Cookie:'__Host-atlas_session=valid'},body:JSON.stringify(input)});
 assert.equal((await api(request({title:''}))).status,400);
 assert.equal((await api(request({title:'X',aliases:'bad'}))).status,400);
 const r=await api(request({title:'X'}));assert.equal(r.status,200);assert.equal((await r.json()).status,'conflict');assert.equal(calls,1);
});
const context=vm.createContext({Date});vm.runInContext(readFileSync(new URL('../../src/app/library/original-artists.js',import.meta.url),'utf8'),context);
test('applying a choice preserves resource links, unrelated tags and named existing singers',()=>{
 const data={tags:[{id:'performer-unadded',name:'未添加',category:'performer'},{id:'misc',name:'Other'}],tracks:[{id:'t',title:'X',tagIds:[]}],versions:[{id:'v',trackId:'t',displayName:'',tagIds:['performer-unadded','misc']}],videos:[{id:'video',songVersionId:'v'}]};
 const result={trackId:'t',sourceTitle:'X'},candidate={artists:[{id:'1',name:'A'},{id:'2',name:'B'}],evidence:[]};
 assert.equal(context.applyOriginalArtistChoice(data,result,candidate,()=> 'new'),true);
 assert.equal(data.versions[0].id,'v');assert.equal(data.videos[0].songVersionId,'v');assert.equal(data.versions[0].displayName,'A、B');assert(data.versions[0].tagIds.includes('misc'));assert(!data.versions[0].tagIds.includes('performer-unadded'));
 assert.equal(context.applyOriginalArtistChoice(data,result,{artists:[{id:'3',name:'C'}]},()=> 'new'),false);
 assert.equal(data.versions[0].displayName,'A、B');
});
test('changed titles and deleted songs cannot receive stale search results',()=>{
 const d={tags:[],tracks:[{id:'t',title:'New',tagIds:[]}],versions:[]};assert.equal(context.applyOriginalArtistChoice(d,{trackId:'t',sourceTitle:'Old'},{artists:[artist(1,'A')]},()=> 'new'),false);assert.equal(d.tags.length,0);
});
