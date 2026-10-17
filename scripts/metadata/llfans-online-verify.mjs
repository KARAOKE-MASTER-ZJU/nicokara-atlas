import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {splitLlFansSingers} from './llfans-singers.mjs';
const url=process.env.ATLAS_VERIFY_URL||'https://nicokara-atlas.com';
const response=await fetch(`${url}/api/library`);assert.equal(response.status,200);
const current=await response.json();
if(process.argv.includes('--snapshot')) {
 await writeFile('outputs/llfans/pre-deploy-library.json',JSON.stringify(current));
 console.log(JSON.stringify({version:current.version,tracks:current.data.tracks.length,versions:current.data.versions.length,videos:current.data.videos.length,existingLl:current.data.tracks.filter(t=>t.id.startsWith('llfans:track:')).length}));
}else{
 const library=current.data,ll=library.tracks.filter(t=>t.id.startsWith('llfans:track:')),selected=JSON.parse(await readFile('outputs/llfans/songs-selected-by-id.json','utf8'));
 assert.equal(ll.length,selected.length);
 const byId=new Map(selected.map(s=>[`llfans:track:${s.song_id}`,s]));
 for(let i=0;i<ll.length;i++){if(i)assert(Number(ll[i-1].id.split(':').at(-1))<Number(ll[i].id.split(':').at(-1)));const s=byId.get(ll[i].id);assert.equal(ll[i].title,s.title);assert(s.series.every(series=>ll[i].tagIds.includes(`llfans:series:${series.id}`)));assert.equal(library.versions.find(v=>v.id===`llfans:selected:${s.song_id}`).displayName,s.performer.name);}
 for(const s of selected){const v=library.versions.find(v=>v.id===`llfans:selected:${s.song_id}`);const singerNames=v.tagIds.map(id=>library.tags.find(t=>t.id===id)).filter(t=>t.category==='performer').map(t=>t.name);assert.deepEqual(singerNames,splitLlFansSingers(s.performer.name));}
 const series=library.tags.filter(t=>t.category==='シリーズ');assert.equal(series.length,8);assert(series.every(t=>!('color' in t)));
 const previous=JSON.parse(await readFile('outputs/llfans/pre-deploy-library.json','utf8')).data;
 const ids=new Set(library.videos.map(v=>v.id));assert(previous.videos.every(v=>ids.has(v.id)));
 const scriptResponse=await fetch(`${url}/src/standalone.js`);assert.equal(scriptResponse.status,200);const script=await scriptResponse.text();assert(script.includes("group('シリーズ'"));
 const result={verifiedAt:new Date().toISOString(),url,songs:ll.length,seriesTags:series.length,sourceIdOrder:true,exactTitles:true,unnumberedSingers:true,existingVideosPreserved:previous.videos.length,totalVideos:library.videos.length,frontendSeriesFilterDeployed:true};
 await writeFile('outputs/llfans/online-verification.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
