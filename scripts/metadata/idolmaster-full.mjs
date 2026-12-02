import { addDisc } from "#atlas-server/dist/modules/metadata/sources/fuji/review/catalog-scan.js";
import { addTrack } from "#atlas-server/dist/modules/metadata/sources/fuji/catalog.js";
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import { HttpClient } from '#atlas-server/dist/modules/metadata/collection/http-client.js';
import { atomicJson, readJson } from '#atlas-server/dist/modules/metadata/collection/snapshot-files.js';
import { projects, emptyCatalog, sourceRef, review } from '#atlas-server/dist/domains/metadata/rules/model.js';
import { key } from '#atlas-server/dist/modules/metadata/identity.js';

const out = resolve('outputs/idolmaster-full');
await mkdir(out, {recursive:true});
const project = projects[2];
const http = new HttpClient(resolve('outputs/song-metadata/cache'), {ttl: 7 * 86400000});
const state = await readJson(join(out, 'checkpoint.json'), {music:{}, discs:{}, live:{}, failures:[]});
const catalog = emptyCatalog();
const details = new Map();
const stats = {stage:'verify', total:0, music:0, discs:0, live:0, failures:0};
const save = async () => {
  stats.failures = state.failures.length;
  stats.versions = catalog.versions.length;
  await atomicJson(join(out,'checkpoint.json'), state);
  await atomicJson(join(out,'progress.json'), {...stats, at:new Date().toISOString()});
};
function failure(stage,id,url,error) {
  const entry = {stage,id:String(id),url,status:error.status??null,reason:error.message,at:new Date().toISOString()};
  state.failures = state.failures.filter(f=>!(f.stage===stage && f.id===String(id)));
  state.failures.push(entry);
}
function clearFailure(stage,id){state.failures=state.failures.filter(f=>!(f.stage===stage&&f.id===String(id)));}
async function batches(items, operation) {
  for(let i=0;i<items.length;i+=3){
    await Promise.all(items.slice(i,i+3).map(operation));
    await save();
    if(i%30===0) console.log(JSON.stringify(stats));
  }
}
await http.verifyPolicy(project.origin);
const guidance = await http.request(`${project.origin}/llms.txt`, {json:false});
if(!guidance.data.includes('https://api.fujiwarahaji.me/v4/list?type=music')) throw new Error('API guidance changed');
await http.verifyPolicy('https://api.fujiwarahaji.me',{documentedApi:true});
const listing = await http.request(`${project.api}list?type=music`);
if(!Array.isArray(listing.data))throw new Error('Invalid directory');
listing.data.forEach(row=>addTrack(catalog,project,row,listing.collectedAt));
stats.total=listing.data.length;
// Owner explicitly permits a single HTML request for this complete metadata directory.
const html = await http.request(`${project.origin}/sitemap/musiclist`,{json:false});
const brands = {};
for(const match of html.data.matchAll(/<li\b([^>]*\bdata-brand=[^>]*)>([\s\S]*?)<\/li>/g)) {
  const brand=match[1].match(/data-brand=["']([^"']+)/)?.[1];
  const id=match[2].match(/href=["']https:\/\/fujiwarahaji\.me\/music\/[^/]+\/(\d+)/)?.[1];
  const typeJson=match[1].match(/data-musictype='([^']*)'/)?.[1];
  if(id)brands[id]={brand,types:typeJson?JSON.parse(typeJson):[],source:html.url,collectedAt:html.collectedAt};
}
await atomicJson(join(out,'brands.json'),brands);
stats.stage='music';
await batches(listing.data,async row=>{
  const id=String(row.song_id),url=`${project.api}music?id=${id}`,file=join(out,`music-${id}.json`);
  try {
    let item=state.music[id]?await readJson(file,null):null;
    if(!item){
      const response=await http.request(url);
      const d=response.data;
      if(String(d.song_id)!==id||d.type!=='music')throw new Error('Invalid music detail');
      item={song_id:d.song_id,name:d.name,music_type:d.music_type??row.music_type,kana:d.kana??null,member:d.member??null,disc:d.disc??null,live:d.live??null,original:d.original??null,remix:d.remix??null,collectedAt:response.collectedAt,url};
      await atomicJson(file,item);state.music[id]=true;
    }
    details.set(id,item);clearFailure('music',id);
    stats.music++;
  }catch(error){failure('music',id,url,error);}
});
await atomicJson(join(out,'details.json'),[...details.values()]);
const discs=new Map(),lives=new Map();
for(const detail of details.values()){
  for(const disc of detail.disc||[])if(disc.tax_id)discs.set(String(disc.tax_id),disc);
  for(const live of detail.live||[])if(live.tax_id)lives.set(String(live.tax_id),live);
}
stats.discTotal=discs.size;stats.liveTotal=lives.size;
stats.stage='discs';
await batches([...discs],async([id])=>{
  const url=`${project.api}tax?id=${id}`,file=join(out,`disc-${id}.json`);
  try{
    let response=state.discs[id]?await readJson(file,null):null;
    if(!response){response=await http.request(url);await atomicJson(file,response);state.discs[id]=true;}
    addDisc(catalog,project,response.data,response.collectedAt);
    // The source explicitly says these people have separate solo recordings. Do not combine them.
    if(response.data.setlist===false){
      for(const row of response.data.song||response.data.music||[]){
        for(const person of Array.isArray(row.member)?row.member:[]){
          if(person.solo!==true||!person.tax_id||!person.name)continue;
          addEvidence(row,[person],sourceRef(project,`disc:${id}:song:${row.song_id}:solo:${person.tax_id}`,response.data.link,response.collectedAt),'explicit_solo_recording');
        }
      }
    }
    clearFailure('disc',id);stats.discs++;
  }catch(error){failure('disc',id,url,error);}
});
// Only fetch live setlists that can supply evidence for otherwise unresolved songs.
const resolved=()=>new Set(catalog.versions.map(v=>v.trackId));
const neededLiveIds=new Set();
const discResolved=resolved();
for(const detail of details.values())if(!discResolved.has(`fujiwarahaji:music:${detail.song_id}`))for(const live of detail.live||[])neededLiveIds.add(String(live.tax_id));
stats.liveRequested=neededLiveIds.size;
stats.stage='live';
await batches([...neededLiveIds],async id=>{
  const url=`${project.api}tax?id=${id}`,file=join(out,`live-${id}.json`);
  try{
    let response=state.live[id]?await readJson(file,null):null;
    if(!response){response=await http.request(url);await atomicJson(file,response);state.live[id]=true;}
    const live=response.data;
    if(live.type!=='live'||!Array.isArray(live.song||live.music))throw new Error('Invalid live setlist');
    for(const [index,row]of(live.song||live.music).entries()){
      if(!row.song_id)continue;
      const members=Array.isArray(row.member)?row.member:[],units=Array.isArray(row.unit)?row.unit:[];
      const credits=[...units,...members];
      if(row.member_text||!credits.length||credits.some(p=>!p.tax_id||!p.name)){review(catalog,'unresolved_live_credit',{trackId:`fujiwarahaji:music:${row.song_id}`,liveId:id,index});continue;}
      addEvidence(row,credits,sourceRef(project,`live:${id}:song:${row.song_id}:row:${index}`,live.link,response.collectedAt),'live_setlist');
    }
    clearFailure('live',id);stats.live++;
  }catch(error){failure('live',id,url,error);}
});
function addEvidence(row,credits,source,basis){
  const track=catalog.tracks.find(t=>t.id===`fujiwarahaji:music:${row.song_id}`);if(!track)return;
  const performerIds=[...new Set(credits.map(p=>{
    const id=`fujiwarahaji:${p.type}:${p.tax_id}`;
    if(!catalog.performers.some(v=>v.id===id))catalog.performers.push({id,projectId:project.id,name:p.name,kind:p.type==='unit'?'group':'person',source:sourceRef(project,`${p.type}:${p.tax_id}`,p.link,source.collectedAt)});
    return id;
  }))].sort();
  const id=`metadata:${key(track.id,performerIds,[])}`;
  const existing=catalog.versions.find(v=>v.id===id);
  if(existing){if(!existing.sources.some(s=>s.id===source.id))existing.sources.push(source);}
  else catalog.versions.push({id,trackId:track.id,projectId:project.id,performerIds,variant:[],language:null,songType:track.songType,sources:[source],basis});
}
// A sole song-level credited person cannot be confused with a union of historical participants.
// Keep the evidence basis explicit; do not apply this rule to lists containing multiple people.
for(const detail of details.values()){
  const credits=Array.isArray(detail.member)?detail.member:[];
  const unique=[...new Map(credits.map(p=>[`${p.type}:${p.tax_id}`,p])).values()];
  if(unique.length===1&&unique[0].tax_id&&unique[0].name&&!resolved().has(`fujiwarahaji:music:${detail.song_id}`))addEvidence(detail,unique,sourceRef(project,`music:${detail.song_id}:sole-credit`,catalog.tracks.find(t=>t.id===`fujiwarahaji:music:${detail.song_id}`).source.url,detail.collectedAt),'sole_music_credit');
}
stats.stage=state.failures.length?'complete_with_failures':'complete';
stats.coveredSongs=resolved().size;
stats.unresolvedSongs=catalog.tracks.length-stats.coveredSongs;
await atomicJson(join(out,'catalog.json'),catalog);
await atomicJson(join(out,'failures.json'),state.failures);
await save();
await writeFile(join(out,'SOURCE.md'),'来源：アイマス楽曲DB ふじわらはじめ https://fujiwarahaji.me/\nAPI v4 https://api.fujiwarahaji.me/doc/v4\nCC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n数据经结构化整理。/music.member 多人名单仅作待核对关联，不当作一个原唱。单一歌手的歌曲级证据、明确 solo 标记、逐轨唱片名单和现场名单分别保留证据类型。\n');
console.log(JSON.stringify(stats,null,2));
