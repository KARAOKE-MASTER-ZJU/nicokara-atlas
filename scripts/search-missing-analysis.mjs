import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import * as currentRules from './new-resource-rules.mjs';
import * as currentSearch from './search-rules.mjs';

const root=path.resolve(process.argv[2]||'outputs/search-benchmark');
const ref=process.argv[3]||'ae60d1f';
if(!/^[a-zA-Z0-9./_-]+$/u.test(ref))throw Error('Invalid Git ref');
let rules=currentRules,search=currentSearch;
if(ref!=='current'){
 const directory=path.join(root,'diagnostic-'+ref);await fs.mkdir(directory,{recursive:true});
 for(const file of ['search-rules.mjs','new-resource-rules.mjs','tag-rules.mjs'])await fs.writeFile(path.join(directory,file),execFileSync('git',['show',ref+':scripts/'+file]));
 rules=await import(pathToFileURL(path.join(directory,'new-resource-rules.mjs')));
 search=await import(pathToFileURL(path.join(directory,'search-rules.mjs')));
}
const data=JSON.parse(await fs.readFile(path.join(root,'library.json'),'utf8')).data;
const cache=new Map(JSON.parse(await fs.readFile(path.join(root,'cache.json'),'utf8')).map(r=>[r.key,r.data]));
const report=JSON.parse(await fs.readFile(path.join(root,'replay-ae60d1f.json'),'utf8'));
const previous=report.policies.find(p=>['formats-and-credits','previous-release'].includes(p.name));
if(!previous)throw Error('Frozen previous-release policy is missing');
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu,'');
const index=data.tracks.map(t=>({t,names:[t.title,...t.aliases||[]].flatMap(currentSearch.songSearchVariants).map(normalize).filter(Boolean)}));
const counts={},rows=[];
for(const missed of previous.missing){
 const track=data.tracks.find(t=>t.id===missed.id),names=[track.title,...track.aliases||[]];
 const performers=data.versions.filter(v=>v.trackId===track.id).map(v=>v.displayName);
 const item=cache.get('result-v6-ordinary:'+track.title)?.body.items.find(i=>i.bvid===missed.resource.bvid);
 let category='not-retrieved',part,query='',plan,mainMatches=false;
 if(item){
  part=item.parts?.find(p=>Number(p.page)===Number(missed.resource.identity.split('#')[1]));
  const texts=[item.title,...(item.parts||[]).map(p=>p.part)].map(normalize);
  const candidates=index.filter(t=>t.names.some(n=>texts.some(s=>s.includes(n)))).map(t=>t.t);
  const entries=rules.planSourceImport(candidates,item,data.versions);plan=entries.find(p=>p.part.page===part?.page);
  const prepared=ref==='current'?rules.prepareAssignedResourceParts(track.id,item,entries):names.flatMap(name=>rules.prepareNewResourceParts(name,item,null,performers));
  query=rules.sourceCandidateQuery(item,part);mainMatches=names.some(n=>search.matchesSongTitle(item.title,n,true,performers,false));
  const positive=prepared.some(p=>search.resourceIdentity(p.url)===missed.resource.identity);
  if(!part)category='missing-page';
  else if(!search.matchedKaraokeKeywords(item.title,part.part,...rules.videoSourceTags(item)).length)category='missing-karaoke-marker';
  else if(!positive)category=mainMatches?'part-blocks-valid-main-title':'title-boundary-or-spelling';
  else if(!plan?.trackId)category=plan?.candidateIds.length>1?'ambiguous-song-identity':'source-field-parser';
  else if(plan.trackId!==track.id)category='assigned-to-other-song';
  else category='recovered';
  // Preserve global attribution diagnostics even when the shared parser gate
  // would reject the same part; these stages must not be conflated.
  if(ref==='current'&&!positive&&plan?.candidateIds.length>1)category='ambiguous-song-identity';
  if(ref==='current'&&!positive&&plan?.trackId&&plan.trackId!==track.id)category='assigned-to-other-song';
 }
 counts[category]=(counts[category]||0)+1;
 rows.push({category,song:track.title,id:track.id,identity:missed.resource.identity,performers,main:item?.title,part:part?.part,query,mainMatches,plan,reference:missed.resource});
}
await fs.writeFile(path.join(root,'missing-analysis-'+ref+'.json'),JSON.stringify({ref,counts,total:rows.length,rows},null,2));
console.log(JSON.stringify({ref,counts,total:rows.length},null,2));
