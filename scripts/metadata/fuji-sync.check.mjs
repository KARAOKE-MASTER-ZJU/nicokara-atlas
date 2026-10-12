import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {selectDirectory,extractEvidence,pickCredits,sync,labels} from './fuji-song-sync.mjs';
import {mergeFujiLibrary} from '../../server/fuji-library.mjs';
test('directory exact-title minimum ID, excludes cover/remix and explicit deletions',()=>{
 const list=[{song_id:2,name:'A',music_type:'as'},{song_id:1,name:'A',music_type:'ml'},{song_id:3,name:'A (別曲)',music_type:'as'},{song_id:4,name:'B',music_type:'cover'},{song_id:5,name:'C',music_type:'remix'},{song_id:6,name:'D',music_type:'joint'}];assert.deepEqual(selectDirectory(list,[6]).map(s=>s.song_id),[1,3]);
});
test('event-wide members and unordered disc members are not track singers; empty unit remains credit',()=>{
 const p={type:'idol',tax_id:1,name:'A'},unit={type:'unit',tax_id:2,name:'G',member:null};
 const e=extractEvidence({url:'https://api.fujiwarahaji.me/v4/tax?id=4',data:{type:'disc',tax_id:4,setlist:false,member:[p],song:[{song_id:9,member:[p],unit:[unit]}]}},9);
 assert.equal(e.length,1);const picked=pickCredits(e);assert.equal(picked.members.length,0);assert.equal(picked.credits[0].name,'G');
});
test('approved actual cache transforms to 2022 songs; merge is repeatable and preserves manual title and attached resources',async()=>{
 const result=await sync({offline:true});assert.equal(result.songs.length,2022);
 const fixture=JSON.parse(await readFile('tests/fixtures/published-library.json','utf8'));
 const a=mergeFujiLibrary(fixture,result.songs);assert.equal(a.report.addedTracks,2022);assert.equal(a.report.addedVersions,2022);
 assert.deepEqual(Array.from(a.library.tags.filter(t=>t.id.startsWith('fujiwarahaji:series:')),t=>t.name).sort(),Object.values(labels).sort());
 assert(!a.library.tags.some(t=>t.id.startsWith('fujiwarahaji:unit:')));
 const oldUnit=structuredClone(a.library);oldUnit.tags.push({id:'fujiwarahaji:unit:4135',name:'315 ALLSTARS',category:'系列与组合',scope:'track',aliases:[],status:'active'});oldUnit.tracks.find(t=>t.id==='fujiwarahaji:music:8538').tagIds.push('fujiwarahaji:unit:4135');
 const migrated=mergeFujiLibrary(oldUnit,result.songs,result.songs);assert(!migrated.library.tags.some(t=>t.id.startsWith('fujiwarahaji:unit:')));assert.equal(migrated.library.versions.find(v=>v.id==='fujiwarahaji:associated:8538').displayName,'315 ALLSTARS');
 const b=mergeFujiLibrary(a.library,result.songs,result.songs);assert.deepEqual(b.library,a.library);assert.equal(b.report.addedTracks,0);
 const modified=structuredClone(a.library);const id=`fujiwarahaji:music:${result.songs[0].songId}`;modified.tracks.find(t=>t.id===id).title='人工修改';
 const c=mergeFujiLibrary(modified,result.songs,result.songs);assert.equal(c.library.tracks.find(t=>t.id===id).title,'人工修改');assert.equal(JSON.stringify(c.library.videos),JSON.stringify(fixture.videos));
});
