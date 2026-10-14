import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {benchmarkSongs} from './search-benchmark.mjs';
import {prepareAssignedResourceParts,planSourceImport} from './new-resource-rules.mjs';
import {resourceIdentity,songSearchVariants} from './search-rules.mjs';

const root=path.resolve(process.argv[2]||'outputs/search-benchmark');
const baselineRef=process.argv[3]||'ae60d1f';
if(!/^[a-zA-Z0-9./_-]+$/u.test(baselineRef))throw Error('Invalid baseline Git ref');
await fs.mkdir(path.join(root,'legacy'),{recursive:true});
for(const file of ['search-rules.mjs','new-resource-rules.mjs','tag-rules.mjs'])await fs.writeFile(path.join(root,'legacy',file),execFileSync('git',['show',baselineRef+':scripts/'+file]));
const raw=JSON.parse(await fs.readFile(path.join(root,'library.json'),'utf8')),library=raw.data||raw;
const songs=benchmarkSongs(library),cache=JSON.parse(await fs.readFile(path.join(root,'cache.json'),'utf8'));
const cached=new Map(cache.map(r=>[r.key,r]));
const legacy=await import(pathToFileURL(path.join(root,'legacy/new-resource-rules.mjs')));
const policies=[['previous-release',legacy.prepareAssignedResourceParts?null:legacy.prepareNewResourceParts,legacy.planSourceImport],['single-source-decision',null,planSourceImport]];
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu,'');
const trackIndex=library.tracks.map(track=>({track,names:[track.title,...track.aliases||[]].flatMap(songSearchVariants).map(normalize).filter(Boolean)}));
const plans=new Map();
const report={baselineRef,libraryVersion:raw.version,songs:songs.length,resources:songs.reduce((n,s)=>n+s.resources.length,0),cachedSongs:0,knownVideoRecall:0,knownPartRecall:0,policies:[],missingRetrieval:[],dates:{},limitations:['This is a replay of completed production searches, not a fresh search crawl.','Unlabelled candidates are unknown; their correctness cannot be estimated from positive labels alone.','Candidate-part recall is measured independently of global track/version assignment.']};
const counters=new Map(policies.map(([name])=>[name,{name,reference:0,kept:0,retrievedReference:0,keptRetrieved:0,unknownParts:0,unknownCandidates:[],crossSongConflicts:[],missing:[],groups:{}}]));
const owners=new Map();for(const song of songs)for(const r of song.resources){if(!owners.has(r.identity))owners.set(r.identity,new Set());owners.get(r.identity).add(song.id);}
for(const song of songs){
 const saved=cached.get('result-v6-ordinary:'+song.title);if(!saved)throw Error('Missing complete production search for '+song.title);
 report.cachedSongs++;report.dates[song.id]=saved.updated_at;
 const items=saved.data.body.items,foundVideos=new Set(items.map(x=>x.bvid)),foundParts=new Set(items.flatMap(x=>(x.parts?.length?x.parts:[{page:1}]).map(p=>x.bvid+'#'+p.page)));
 for(const r of song.resources){if(foundVideos.has(r.bvid))report.knownVideoRecall++;if(foundParts.has(r.identity))report.knownPartRecall++;else report.missingRetrieval.push({song:song.title,resource:r});}
 for(const [name,prepare,plan] of policies){
  const c=counters.get(name);c.groups[song.group]||={reference:0,kept:0};
  const accepted=new Set(items.flatMap(item=>{
   const key=name+'|'+JSON.stringify({bvid:item.bvid,title:item.title,parts:item.parts,tag:item.tag,tags:item.tags,description:item.description,desc:item.desc});let mapped=plans.get(key);
   if(!mapped){
    const texts=[item.title,...(item.parts||[]).map(p=>p.part)].map(normalize);
    const candidates=trackIndex.filter(t=>t.names.some(n=>texts.some(text=>text.includes(n)))).map(t=>t.track);
    const entries=plan(candidates,item,library.versions);
    mapped={entries,ids:new Map(entries.map(p=>[Number(p.part.page)||1,p.trackId]))};plans.set(key,mapped);
   }
   if(!prepare)return (name==='previous-release'?legacy.prepareAssignedResourceParts:prepareAssignedResourceParts)(song.id,item,mapped.entries);
   return [song.title,...song.aliases||[]].flatMap(n=>prepare(n,item,null,song.performers)).filter(p=>mapped.ids.get(Number(p.page)||1)===song.id);
  }).map(p=>resourceIdentity(p.url)));
  const references=new Set(song.resources.map(r=>r.identity));
  for(const r of song.resources){c.reference++;c.groups[song.group].reference++;if(foundParts.has(r.identity))c.retrievedReference++;if(accepted.has(r.identity)){c.kept++;c.groups[song.group].kept++;if(foundParts.has(r.identity))c.keptRetrieved++;}else c.missing.push({id:song.id,song:song.title,resource:r,retrieved:foundParts.has(r.identity)});}
  for(const identity of accepted)if(!references.has(identity)){
   c.unknownParts++;const item=items.find(i=>identity.startsWith(i.bvid+'#')),part=item.parts?.find(p=>Number(p.page)===Number(identity.split('#')[1]));
   c.unknownCandidates.push({song:song.title,trackId:song.id,identity,title:item.title,part:part?.part||'',tag:item.tag});
   if(owners.has(identity)&&!owners.get(identity).has(song.id))c.crossSongConflicts.push({song:song.title,identity,knownOwners:[...owners.get(identity)]});
  }
 }
}
report.policies=[...counters.values()].map(c=>{
 const missingCounts=new Map();for(const r of c.missing)missingCounts.set(r.id,(missingCounts.get(r.id)||0)+1);
 const withResources=songs.filter(s=>s.resources.length);
 return {...c,recall:c.kept/c.reference,conditionalRecall:c.keptRetrieved/c.retrievedReference,songsWithReference:withResources.length,songsWithAnyKnownAccepted:withResources.filter(s=>(missingCounts.get(s.id)||0)<s.resources.length).length,songsFullyRecovered:withResources.filter(s=>!missingCounts.has(s.id)).length};
});
report.knownVideoRecall/=report.resources;report.knownPartRecall/=report.resources;
const missedKey=r=>r.id+'|'+r.resource.identity;
const previousMissing=new Set(report.policies[0].missing.map(missedKey)),currentMissing=new Set(report.policies[1].missing.map(missedKey));
report.comparison={recovered:report.policies[0].missing.filter(r=>!currentMissing.has(missedKey(r))).length,lostPreviousPositives:report.policies[1].missing.filter(r=>!previousMissing.has(missedKey(r))),netGain:report.policies[1].kept-report.policies[0].kept};
report.limitations[2]='Includes global source assignment against all library songs; index includes exact titles, aliases and constrained long-vowel variants. Exact identity outranks variants; general kana typo matching is disabled.';
await fs.writeFile(path.join(root,'replay.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,dates:undefined,missingRetrieval:report.missingRetrieval.length,policies:report.policies.map(({missing,crossSongConflicts,unknownCandidates,...c})=>({...c,missing:missing.length,crossSongConflicts:crossSongConflicts.length}))},null,2));
