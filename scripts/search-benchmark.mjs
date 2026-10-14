import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {matchesSongTitle,matchedKaraokeKeywords,resourceIdentity} from './search-rules.mjs';
import {prepareNewResourceParts} from './new-resource-rules.mjs';
import {AdaptiveSearchPolicy} from '../worker/search-policy.mjs';
import {buildVisitorCookie} from '../worker/visitor-session.mjs';
import {readSearchPage} from '../worker/search-results.mjs';

export const QUERY_MODIFIERS=['纯k投屏','ニコカラ','カラオケ','ビリカラ','卡拉OK字幕','纯k','KTV','卡拉OK','on vocal','off vocal',''];
export const queryKeyword=(song,modifier)=>[song.title,modifier==='@performer'?song.performers[0]:modifier].filter(Boolean).join(' ');
const clean=s=>String(s||'').replace(/<[^>]*>/g,'').replace(/&#x([0-9a-f]+);/gi,(_,x)=>String.fromCodePoint(parseInt(x,16))).replace(/&#(\d+);/g,(_,x)=>String.fromCodePoint(Number(x))).replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&apos;/g,"'");
const compact=s=>clean(s).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu,'');
export function benchmarkSongs(library){
 const versions=new Map(library.versions.map(v=>[v.id,v.trackId]));
 return library.tracks.filter(t=>t.tagIds.some(id=>['metadata-project:bang-dream','bandori-cover'].includes(id))).map(t=>({...t,group:t.tagIds.includes('bandori-cover')?'cover':'original',performers:library.versions.filter(v=>v.trackId===t.id).map(v=>v.displayName).filter(Boolean),resources:library.videos.filter(v=>versions.get(v.songVersionId)===t.id&&!v.tagIds.includes('pending-review')&&v.platform==='Bilibili').map(v=>({identity:resourceIdentity(v.url),bvid:v.url.match(/BV[\w]+/u)?.[0],title:v.sourceTitle||v.title,part:v.sourcePartTitle||'',tags:v.sourceTags||[],duration:v.duration||'',available:v.available!==false}))}));
}
export function filterCandidate(song,item,policy){
 const names=[song.title,...song.aliases||[]];
 const marker=matchedKaraokeKeywords(item.title,item.tag).length>0;
 if(policy==='production-markers')return names.some(n=>compact(item.title).includes(compact(n))||matchesSongTitle(item.title,n,true))&&['纯k投屏','ニコカラ','カラオケ','ビリカラ','卡拉OK字幕'].some(k=>compact(item.title+' '+item.tag).includes(compact(k)));
 if(policy==='broad-markers')return marker&&names.some(n=>matchesSongTitle(item.title,n));
 if(policy==='boundary')return marker&&names.some(n=>matchesSongTitle(item.title,n,true,song.performers,false));
 if(policy==='parts')return names.some(n=>prepareNewResourceParts(n,item,null,song.performers).length>0);
 if(policy==='explicit-vocal')return filterCandidate(song,item,'broad-markers')&&/(?:on|off)[ _-]*vocal|原唱|伴奏/iu.test([item.title,item.tag,...(item.parts||[]).map(p=>p.part)].join(' '));
 if(policy==='duration-120-420'){
  const values=(item.parts?.length?item.parts:[item]).map(p=>String(p.duration||'').split(':').reduce((n,x)=>n*60+Number(x),0));
  return filterCandidate(song,item,'broad-markers')&&values.some(n=>n>=120&&n<=420);
 }
 throw Error('Unknown policy');
}
async function main(){
 const args=process.argv.slice(2),mode=args[0]||'report',root=path.resolve(args[1]||'outputs/search-benchmark');
 const raw=JSON.parse(await fs.readFile(path.join(root,'library.json'),'utf8')),songs=benchmarkSongs(raw.data||raw);
 await fs.mkdir(path.join(root,'requests'),{recursive:true});
 await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({libraryVersion:raw.version,songs:songs.map(s=>({id:s.id,title:s.title,group:s.group,referenceResources:s.resources.length})),counts:{original:songs.filter(s=>s.group==='original').length,cover:songs.filter(s=>s.group==='cover').length,resources:songs.reduce((n,s)=>n+s.resources.length,0)}},null,2));
 const cacheKey=(keyword,order,page)=>createHash('sha256').update(JSON.stringify([keyword,order,page])).digest('hex');
 const read=async(keyword,order,page)=>{try{return JSON.parse(await fs.readFile(path.join(root,'requests',cacheKey(keyword,order,page)+'.json'),'utf8'));}catch{return null;}};
 if(mode==='collect'){
  const count=Number(args[2]||songs.length),modifiers=args[3]?args[3].split('|'):QUERY_MODIFIERS,order=args[4]||'stow',maxPages=Number(args[5]||1);
  // Fixed deterministic interleaved sample; no selection using search outcomes.
  const selected=[...songs].sort((a,b)=>createHash('sha256').update(a.id).digest('hex').localeCompare(createHash('sha256').update(b.id).digest('hex'))).slice(0,count);
  const policy=new AdaptiveSearchPolicy({state:{tier:2}});
  const headers={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',Referer:'https://www.bilibili.com/'};
  const home=await fetch('https://www.bilibili.com/',{headers,signal:AbortSignal.timeout(15000)});
  headers.Cookie=await buildVisitorCookie(home.headers.getSetCookie(),async cookie=>{const r=await fetch('https://api.bilibili.com/x/frontend/finger/spi',{headers:{...headers,Cookie:cookie},signal:AbortSignal.timeout(15000)});return (await r.json()).data;});
  let requests=0;
  for(let i=0;i<selected.length;i++){
   const song=selected[i];
   for(const modifier of modifiers){
    const keyword=queryKeyword(song,modifier);
    for(let page=1;page<=maxPages;page++){
     let row=await read(keyword,order,page);
     if(!row?.success){
      row=await policy.run(async()=>{
       const r=await fetch('https://api.bilibili.com/x/web-interface/search/type?'+new URLSearchParams({search_type:'video',keyword,order,page:String(page),page_size:'20'}),{headers,signal:AbortSignal.timeout(15000)}),text=await r.text();
       let body;try{body=JSON.parse(text);}catch{throw Object.assign(Error(`Non-JSON response HTTP ${r.status}`),{searchRejected:[412,429].includes(r.status)});}
       if(!r.ok||body.code!==0||body.data?.v_voucher)throw Object.assign(Error(`HTTP ${r.status}; code ${body.code}; voucher ${!!body.data?.v_voucher}`),{searchRejected:[412,429].includes(r.status)||[-352,-412].includes(body.code)||!!body.data?.v_voucher});
       const result=readSearchPage(body.data,page);
       return {success:true,keyword,order,page,at:new Date().toISOString(),finished:result.finished,numResults:body.data.numResults,rows:result.rows.map(x=>({bvid:x.bvid,title:clean(x.title),tag:clean(x.tag),author:x.author,duration:x.duration,mid:x.mid}))};
      }).catch(error=>({success:false,keyword,order,page,at:new Date().toISOString(),error:error.message}));
      await fs.writeFile(path.join(root,'requests',cacheKey(keyword,order,page)+'.json'),JSON.stringify(row));requests++;
      if(!row.success){console.log(JSON.stringify({song:i+1,total:selected.length,requests,error:row.error}));throw Error('Collection stopped; resume after upstream recovery. Failed request is not a zero-result search.');}
     }
     if(row.finished)break;
    }
   }
   console.log(JSON.stringify({song:i+1,total:selected.length,title:song.title,requests}));
   await fs.writeFile(path.join(root,'progress.json'),JSON.stringify({at:new Date().toISOString(),completed:i+1,total:selected.length,requests,order,modifiers,maxPages}));
  }
 }
 if(mode==='report'){
  const filters=['production-markers','broad-markers','boundary','parts','explicit-vocal','duration-120-420'],records=[];
  for(const name of await fs.readdir(path.join(root,'requests'))){const r=JSON.parse(await fs.readFile(path.join(root,'requests',name)));if(r.success)records.push(r);}
  const report={generatedAt:new Date().toISOString(),songs:songs.length,referenceResources:songs.reduce((n,s)=>n+s.resources.length,0),requests:records.length,queryPolicies:[],filterAudit:[],limitations:['Reference positives are manually verified; unlabelled candidates are unknown, not proven false positives.','BV retrieval recall and exact BV#page resource recall are distinct.','No published-reference whitelist is used by a candidate filter.']};
  for(const filter of filters){let kept=0,total=0;const missing=[];
   for(const song of songs)for(const r of song.resources){total++;const item={bvid:r.bvid,title:r.title,tag:r.tags.join(','),parts:[{page:Number(r.identity.split('#')[1]),part:r.part,duration:r.duration}]};if(filterCandidate(song,item,filter))kept++;else missing.push({trackId:song.id,title:song.title,resource:r});}
   report.filterAudit.push({filter,total,kept,recall:kept/total,missing});
  }
  const combinations=[...QUERY_MODIFIERS,'@performer'].map(m=>[m]).concat([QUERY_MODIFIERS.slice(0,5),['纯k','ニコカラ','カラオケ','KTV'],QUERY_MODIFIERS]);
  for(const order of ['stow','totalrank'])for(const modifiers of combinations){
   let completed=0,known=0,retrieved=0,accepted=0,unknown=0;const perSong=[];
   for(const song of songs){
    const queried=modifiers.map(m=>records.filter(r=>r.keyword===queryKeyword(song,m)&&r.order===order));
    if(queried.some(rs=>!rs.some(r=>r.page===1)))continue;
    completed++;const rows=new Map(queried.flat(2).flatMap(r=>r.rows).map(r=>[r.bvid,r]));const positives=new Set(song.resources.map(r=>r.bvid));
    known+=positives.size;let found=0,kept=0,extra=0;
    for(const id of positives){if(rows.has(id)){found++;if(filterCandidate(song,rows.get(id),'broad-markers'))kept++;}}
    for(const row of rows.values())if(!positives.has(row.bvid)&&filterCandidate(song,row,'broad-markers'))extra++;
    retrieved+=found;accepted+=kept;unknown+=extra;perSong.push({id:song.id,title:song.title,known:positives.size,retrieved:found,accepted:kept,unknown:extra});
   }
   if(completed)report.queryPolicies.push({order,modifiers,completed,known,retrieved,accepted,unknown,retrievalRecall:retrieved/known,acceptedRecall:accepted/known,perSong});
  }
  await fs.writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,filterAudit:report.filterAudit.map(({missing,...r})=>({...r,missing:missing.length})),queryPolicies:report.queryPolicies.map(({perSong,...r})=>r)},null,2));
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
