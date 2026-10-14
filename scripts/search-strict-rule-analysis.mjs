import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {planSourceImport,resourceFormatLabel,sourceCandidateQuery} from './new-resource-rules.mjs';
import {matchesSongTitle,songSearchVariants} from './search-rules.mjs';

const root=path.resolve(process.argv[2]||'outputs/search-benchmark');
const baselineRef=process.argv[3]||'be5735c';
if(!/^[a-zA-Z0-9./_-]+$/u.test(baselineRef))throw Error('Invalid baseline ref');
const baseline=JSON.parse(await fs.readFile(path.join(root,`replay-${baselineRef}.json`),'utf8')).policies.at(-1);
const directory=path.join(root,'strict-baseline-'+baselineRef);
await fs.mkdir(directory,{recursive:true});
for(const file of ['search-rules.mjs','new-resource-rules.mjs','tag-rules.mjs'])await fs.writeFile(path.join(directory,file),execFileSync('git',['show',baselineRef+':scripts/'+file]));
const legacy=await import(pathToFileURL(path.join(directory,'new-resource-rules.mjs')));
const data=JSON.parse(await fs.readFile(path.join(root,'library.json'),'utf8')).data;
const cached=new Map(JSON.parse(await fs.readFile(path.join(root,'cache.json'),'utf8')).map(r=>[r.key,r.data]));
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu,'');
const index=data.tracks.map(track=>({track,names:[track.title,...track.aliases||[]].flatMap(songSearchVariants).map(normalize).filter(Boolean)}));
const rows=[],causes={};
for(const missed of baseline.missing){
 const track=data.tracks.find(t=>t.id===missed.id),performers=data.versions.filter(v=>v.trackId===track.id).map(v=>v.displayName);
 const item=cached.get('result-v6-ordinary:'+track.title)?.body.items.find(i=>i.bvid===missed.resource.bvid);
 const page=Number(missed.resource.identity.split('#')[1]);
 const part=item?.parts?.find(p=>Number(p.page)===page);
 let cause='search-missing',before,after,parentBefore;
 if(part){
  const texts=[item.title,...item.parts.map(p=>p.part)].map(normalize);
  const candidates=index.filter(t=>t.names.some(n=>texts.some(text=>text.includes(n)))).map(t=>t.track);
  before=legacy.planSourceImport(candidates,item,data.versions).find(p=>Number(p.part.page)===page);
  after=planSourceImport(candidates,item,data.versions).find(p=>Number(p.part.page)===page);
  parentBefore=legacy.planSourceImport(candidates,{...item,parts:[{page,part:''}]},data.versions)[0];
  const mainMatches=[track.title,...track.aliases||[]].some(n=>matchesSongTitle(item.title,n,true,performers,false));
  if(before?.candidateIds.length>1)cause='same-name-ambiguity';
  else if(before?.candidateIds.length&&!before.candidateIds.includes(track.id))cause='other-named-page';
  else if(parentBefore?.trackId!==track.id)cause=mainMatches?'parent-field-parser':'title-boundary-or-spelling';
  else if(/合集|串烧|メドレー|medley|collection|歌单|playlist/iu.test(item.title))cause='collection-fallback-block';
  else if(resourceFormatLabel(part.part)||sourceCandidateQuery(item,part)===item.title||/_(?:yurika出力|\d*nicokaraoutput|bilibili|\d+out)/iu.test(part.part))cause='explicit-format-or-export';
  else cause='unresolved-page-title';
 }
 const recovered=after?.trackId===track.id;
 causes[cause]||={missing:0,recovered:0};causes[cause].missing++;causes[cause].recovered+=Number(recovered);
 rows.push({cause,recovered,song:track.title,trackId:track.id,identity:missed.resource.identity,title:item?.title,part:part?.part,before,parentBefore,after});
}
const report={baselineRef,total:rows.length,recovered:rows.filter(r=>r.recovered).length,remaining:rows.filter(r=>!r.recovered).length,causes,rows};
await fs.writeFile(path.join(root,'strict-rule-analysis.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,rows:undefined},null,2));
