import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {matchesSongTitle} from '@atlas/shared/rules/search-rules.mjs';
const input='outputs/library-audit-20261010-snapshot.json';
const raw=await fs.readFile(input,'utf8'), snapshot=JSON.parse(raw),d=snapshot.data;
const tracks=new Map(d.tracks.map(t=>[t.id,t])), versions=new Map(d.versions.map(v=>[v.id,v])),tags=new Map(d.tags.map(t=>[t.id,t]));
const compact=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu,'');
function identity(url){try{const u=new URL(url);const bv=u.pathname.match(/BV[\da-z]+/iu)?.[0];return `${u.hostname.toLowerCase().replace(/^www\./,'')}|${bv||u.pathname}|${u.searchParams.get('p')||'1'}`;}catch{return '';}}
const grouped=new Map(), all=[];
const homonyms=new Map();for(const t of d.tracks){const k=compact(t.title);if(!homonyms.has(k))homonyms.set(k,[]);homonyms.get(k).push(t);}
for(const v of d.videos){const ver=versions.get(v.songVersionId),t=tracks.get(ver?.trackId), key=identity(v.url);const title=v.sourceTitle||v.title||'',part=v.sourcePartTitle||'';
 const performers=(ver?.tagIds||[]).map(id=>tags.get(id)?.name).filter(Boolean);
 const names=[t?.title,...t?.aliases||[]].filter(Boolean);
 const match=names.find(n=>matchesSongTitle(title,n,true,performers)||matchesSongTitle(part,n,true,performers));
 const loose=names.find(n=>compact(n)&&[title,part].some(s=>compact(s).includes(compact(n))));
 const row={id:v.id,versionId:v.songVersionId,trackId:t?.id||ver?.trackId||'',song:t?.title||'',aliases:(t?.aliases||[]).join('；'),version:ver?.displayName||'',title:v.title||'',sourceTitle:title,part,url:v.url||'',key,note:v.note||'',status:'标题匹配',reason:'资源标题或分P标题匹配歌曲名/别名',action:'保留',decision:'',related:'',candidate:''};
 if(!ver||!t){row.status='断链';row.reason=!ver?'资源引用的歌曲版本不存在':'版本引用的歌曲不存在';row.action='建议删除孤立资源';}
 else if(!key){row.status='无效URL';row.reason='URL为空或无法解析';row.action='需人工复核';}
 else if(t.id==='unclassified-resources'||t.title==='未归类'){row.status='未归类';row.reason='资源暂存于未归类歌曲，不能判为错配';row.action='需人工归类';}
 else if(!match){row.status=loose?'匹配边界可疑':'未匹配歌曲名';row.reason=loose?'包含歌曲名但不能确认完整歌名边界':'资源标题和分P标题均未匹配歌曲名及别名；可能缺别名或标题简写';row.action='需人工复核';}
 if(t&&row.status!=='未归类'){
  const text=part&&names.some(n=>compact(part).includes(compact(n)))?part:title, norm=text.normalize('NFKC').toLowerCase();
  const exactTitle=t.title.normalize('NFKC').toLowerCase();
  const extend=(patterns,reason)=>{if(patterns.some(p=>p.test(norm))){row.status='疑似错配';row.reason=reason;row.action='建议删除当前资源关联（待确认）';}};
  if(exactTitle==='after the rain')extend([/after the rain/],'After the Rain 在资源标题中为艺人名；标题实际为另一歌曲，与当前歌曲名同词误匹配');
  if(exactTitle==='anniversary')extend([/\d+(?:st|nd|rd|th)?\s*anniversary/],'Anniversary 出现在周年场次描述中，资源实际标题为另一歌曲');
  if(exactTitle==='memories')extend([/(?:mechanized|dance in the|luminous|remember|calling|ray of|of|greatest|shiny sky|all stars|precious|sweet|eternal|lovely|happy|summer|snow|lasting|lost|fragment(?:s)? of|melodies? and)\s+memories/],'资源为包含 Memories 的另一完整歌名或作品名，不能仅凭单词归入 Memories');
  if(exactTitle==='destiny')extend([/(?:sound of|across the|eternal|truth of my|exceed the|change the|rebel of|men of|love is|light of|edge of|last|my|new|sweet|final|our|dream of|with you.*|wheel of)\s+destiny|destiny\s*[-ー]\s*太陽/],'资源完整歌名为另一首包含 Destiny 的歌曲，当前歌名仅是其中一部分');
  if(exactTitle==='alive')extend([/(?:stay|be|come|still|we are|keep|dead or|feel|being|get|dreams? are|kids)\s+alive/],'资源完整歌名或艺人名包含 Alive，但不是当前歌曲 ALIVE');
  if(exactTitle==='change')extend([/(?:life will|never gonna|can|make a|time to|wind of)\s+change|change!{2,}/],'资源为另一完整歌名，当前 chAngE/Change 只匹配部分名称');
  if(exactTitle==='everlasting')extend([/everlasting\s+love/],'资源标题明确为中森明菜 Everlasting Love，与当前 Everlasting 不同');
  if(exactTitle==='楽園')extend([/楽園fantasm/],'资源完整歌名为 楽園fantasm，与当前 関裕美 的 楽園 不同');
  if(exactTitle==='happy!')extend([/ハニースパイス/],'资源标注为 ハニースパイスRe. 的 Happy，与当前偶像大师 Happy! 关联可疑');
  const peers=(homonyms.get(compact(t.title))||[]).filter(x=>x.id!==t.id);
  const verNames=new Set(d.versions.filter(v=>[t.id,...peers.map(x=>x.id)].includes(v.trackId)).map(v=>compact(v.displayName)).filter(Boolean));
  const currentCredits=[ver?.displayName,...performers].filter(Boolean).some(n=>compact(n).length>=3&&compact(title).includes(compact(n)));
  if(peers.length&&verNames.size>1&&!currentCredits&&row.action==='保留'){row.status='同名歌曲需核对';row.reason='曲库存在歌手不同的同名歌曲，标题匹配不足以证明为同一作品；翻唱仍可能有效';row.action='需人工复核';}
 }
 if(v.available===false){row.status+='；标记不可用';row.reason+='；曲库标记不可用，未实时验证播放';row.action='需人工复核';}
 all.push(row);if(key){if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(row);}
}
for(const rows of grouped.values()){
 const same=new Map();for(const r of rows){const k=r.versionId;if(!same.has(k))same.set(k,[]);same.get(k).push(r);}
 for(const dup of same.values())if(dup.length>1){dup.sort((a,b)=>b.note.length-a.note.length||a.id.localeCompare(b.id));for(const r of dup.slice(1)){r.status+='；同版本重复';r.reason+='；同一歌曲版本引用同一平台同一视频同一分P多次，需合并标签/备注后去重';r.action='建议合并后删除重复资源';r.related=dup[0].id;}}
 const ids=new Set(rows.map(r=>r.trackId));if(ids.size>1)for(const r of rows){r.related=[r.related,...rows.filter(x=>x.trackId!==r.trackId).map(x=>`${x.song} (${x.trackId})`)].filter(Boolean).join('；');if(!['标题匹配','未归类'].includes(r.status)){r.reason+='；该分P也关联其他歌曲';}}
}
// Alternative title matches are clues, never automatic reassignments.
const suspicious=all.filter(r=>r.action!=='保留');
for(const r of suspicious.filter(r=>r.status.startsWith('未匹配')||r.status.startsWith('匹配边界'))){const alternatives=[];for(const t of d.tracks){if(t.id===r.trackId)continue;const names=[t.title,...t.aliases||[]].filter(n=>compact(n).length>=3);if(names.some(n=>matchesSongTitle(r.part||r.sourceTitle,n,true)))alternatives.push(`${t.title} (${t.id})`);if(alternatives.length>=8)break;}r.candidate=alternatives.join('；');if(alternatives.length)r.reason+='；存在其他歌曲的标题匹配，仅作转移候选线索';}
const structural={orphanVersions:d.versions.filter(v=>!tracks.has(v.trackId)).map(v=>v.id),missingTagReferences:[...d.tracks,...d.versions,...d.videos].flatMap(r=>(r.tagIds||[]).filter(id=>!tags.has(id)).map(id=>({record:r.id,tag:id}))),duplicateIds:Object.fromEntries(['tracks','versions','videos','tags'].map(k=>[k,d[k].length-new Set(d[k].map(r=>r.id)).size])),emptyVersions:d.versions.filter(v=>!d.videos.some(r=>r.songVersionId===v.id)).length,tracksWithoutResources:d.tracks.filter(t=>!d.videos.some(r=>versions.get(r.songVersionId)?.trackId===t.id)).length};
const count=rows=>Object.fromEntries([...new Set(rows.map(r=>r.status))].sort().map(s=>[s,rows.filter(r=>r.status===s).length]));
const summary={source:'https://47.114.43.254/api/library',version:snapshot.version,capturedAt:(await fs.stat(input)).mtime.toISOString(),sha256:crypto.createHash('sha256').update(raw).digest('hex'),tracks:d.tracks.length,versions:d.versions.length,resources:d.videos.length,uniqueResources:grouped.size,reviewRows:suspicious.length,suggestedDeletion:suspicious.filter(r=>r.action.startsWith('建议')).length,counts:count(all),structural,limitations:['对全部曲库记录进行关联和标题检查，未逐条播放视频或实时确认源站可用性','标题匹配仅代表文字关联通过，不代表音视频内容与歌曲身份经人工确认','同名不同版本和跨歌曲共用资源不自动删除','源站标题与分P标题来自线上曲库存储；错别字、翻译、缺别名可能导致需人工复核','无资源歌曲与空版本不作为删除候选']};
await fs.writeFile('outputs/library-audit-20261010-analysis.json',JSON.stringify({summary,review:suspicious,all},null,2));console.log(JSON.stringify(summary,null,2));console.log(JSON.stringify(suspicious.slice(0,12),null,2));
