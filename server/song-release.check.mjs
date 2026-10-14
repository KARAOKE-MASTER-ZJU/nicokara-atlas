import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {validDate,validRelease,llSongRelease,assignSongRelease} from './song-release.mjs';
import {planSongReleaseBackfill,backfillSongReleases} from './song-release-backfill.mjs';
import {mergeLlFansLibrary} from './llfans-library.mjs';
import {previewLibrary} from './metadata.mjs';
const plain=value=>JSON.parse(JSON.stringify(value));
const release={date:'2020-02-29',source:'llfans',sourceUrl:'https://ll-fans.jp/data/song/1',basis:'song-release'};
const record={song_id:'1',title:'Song',series:[],performer:{name:'Singer'},source_url:release.sourceUrl,song_released_on:release.date,releases:[{released_at:'2021-01-01'}]};
const library=()=>({tags:[],tracks:[{id:'llfans:track:1',title:'Song',aliases:[],tagIds:[],note:''},{id:'other',title:'Song',aliases:[],tagIds:[],note:''}],versions:[{id:'v',trackId:'llfans:track:1',displayName:'Singer',tagIds:[],note:''}],videos:[{id:'video',songVersionId:'v',title:'Video',url:'https://example.com/video',tagIds:[],publishedDate:9999999999}]});
test('strict calendar dates and safe source URLs, no timestamps or rollover dates',()=>{
 assert(validDate('2020-02-29'));
 for(const value of ['2021-02-29','2020-02-30','2020-13-01','2020-1-1','2020-01-01T00:00:00Z',1577836800000])assert(!validDate(value));
 assert(validRelease(release));assert(validRelease(null));assert(!validRelease({...release,sourceUrl:'javascript:alert(1)'}));assert(!validRelease({...release,sourceUrl:'https://example.com/"'}));
});
test('song date has priority over selected version discs; fallback is explicitly scoped',()=>{
 assert.deepEqual(llSongRelease(record),release);
 const fallback=llSongRelease({...record,song_released_on:null,releases:[{released_at:'2021-01-01'},{released_at:'2019-03-02'},{released_at:'2018-02-30'}]});
 assert.equal(fallback.date,'2019-03-02');assert.equal(fallback.basis,'earliest-known-disc');
 assert.equal(llSongRelease({...record,song_released_on:null,releases:[],released_on:'2021-01-01',publishedAt:'2020-01-01'}),null);
});
test('automatic updates preserve manual dates, explicit unknowns and other sources',()=>{
 for(const old of [null,{...release,source:'manual'},{...release,source:'fujiwarahaji'}]){const track={releaseDate:old};assert.equal(assignSongRelease(track,release),false);assert.deepEqual(track.releaseDate,old);}
 const track={};assert(assignSongRelease(track,release));assert.equal(assignSongRelease(track,release),false);
 const jsonbTrack={releaseDate:{basis:release.basis,date:release.date,source:release.source,sourceUrl:release.sourceUrl}};
 assert.equal(assignSongRelease(jsonbTrack,release),false);
 assert(assignSongRelease(track,{...release,date:'2020-03-01'}));
});
test('backfill matches source IDs and aliases without touching names, resources or same-title songs',()=>{
 const before=library();before.tracks[0].id='merged';before.tracks[0].additionalIds=['llfans:track:1'];before.versions[0].trackId='merged';
 const rows=[{id:'llfans:track:1',kind:'track',source_data:{llfans:record}},{id:'other',kind:'version',source_data:{releaseDate:release}}];
 const plan=planSongReleaseBackfill(before,rows);assert.equal(plan.report.updated,1);assert.equal(plan.report.known,1);
 assert.deepEqual(plain(plan.library.videos),before.videos);assert.deepEqual(plain(plan.library.versions),before.versions);assert.deepEqual(plain(plan.library.tracks[1]),before.tracks[1]);assert.equal(before.tracks[0].releaseDate,undefined);
 assert.equal(planSongReleaseBackfill(plan.library,rows).report.updated,0);
});
test('LL sync populates dates and preserves manual corrections on following runs',()=>{
 const first=mergeLlFansLibrary(library(),[record]).library;
 assert.deepEqual(plain(first.tracks[0].releaseDate),release);
 first.tracks[0].releaseDate={...release,source:'manual',date:'2019-01-01'};
 assert.equal(mergeLlFansLibrary(first,[record]).library.tracks[0].releaseDate.date,'2019-01-01');
});
test('generic catalog sync updates an already imported song date',()=>{
 const source={id:'llfans:song:1',source:'llfans',sourceId:'song:1',url:release.sourceUrl,collectedAt:'2026-10-14T00:00:00Z'};
 const catalog={schemaVersion:1,projects:[{id:'ll',source:'llfans'}],tracks:[{id:'llfans:track:1',projectId:'ll',title:'Song',source,releaseDate:release}],versions:[],performers:[],reviews:[]};
 assert.deepEqual(plain(previewLibrary(catalog,library()).library.tracks[0].releaseDate),release);
});
test('dry run does not write; apply saves a recovery snapshot and writes atomically',async()=>{
 const queries=[],current={data:library(),version:'before'},rows=[{id:'llfans:track:1',kind:'track',source_data:{llfans:record}}];
 const pool={connect:async()=>({release(){},query:async(sql)=>{queries.push(sql);return {rows:sql.startsWith('SELECT data')?[current]:sql.startsWith('SELECT id')?rows:[],rowCount:1};}})};
 assert.equal((await backfillSongReleases(pool)).applied,false);assert(!queries.some(s=>s.startsWith('UPDATE')||s.startsWith('INSERT')));
 queries.length=0;assert.equal((await backfillSongReleases(pool,{apply:true})).applied,true);
 assert(queries.findIndex(s=>s.startsWith('INSERT INTO library_history'))<queries.findIndex(s=>s.startsWith('UPDATE library_state')));assert.equal(queries.at(-1),'COMMIT');
});
test('browser shows plain dates, hides unknown dates and retains future release status; rejects invalid manual inputs',()=>{
 const ctx=vm.createContext({window:{},URL,Intl,Date,esc:s=>String(s).replaceAll('"','&quot;')});
 for(const part of ['song-release','view','interactions'])vm.runInContext(fs.readFileSync(`src/app/${part}.js`,'utf8'),ctx);
 assert.equal(vm.runInContext('songReleaseMarkup({title:"Song"})',ctx),'');
 ctx.track={title:'Song',releaseDate:{...release,date:'2099-01-01'}};
 const html=vm.runInContext('songReleaseMarkup(track)',ctx);assert.match(html,/datetime="2099-01-01"/);assert.match(html,/title="发布时间：2099-01-01（预计）"/);assert.doesNotMatch(html,/<a\b/);
 assert.equal(vm.runInContext('validSongReleaseInput("2021-02-29","")',ctx),false);
 assert.equal(vm.runInContext('validSongReleaseInput("2020-02-29","javascript:alert(1)")',ctx),false);
 assert.equal(vm.runInContext('validSongReleaseInput("2020-02-29","")',ctx),true);
});
