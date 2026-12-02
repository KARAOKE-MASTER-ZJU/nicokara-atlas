import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {selectLlFans} from './llfans-select.mjs';
import {findSourceTrack} from '#atlas-server/dist/domains/metadata/import-review.js';
import {ENDPOINT} from './llfans/endpoint.mjs';
import {excludedLlSongs} from '#atlas-server/metadata/llfans-policy.mjs';

export function duplicateTitles(items,titleOf=item=>item.title) {
 const exact=new Map(),normalized=new Map();
 for(const item of items){const title=titleOf(item);if(typeof title!=='string'||!title.trim())continue;
  for(const [map,key] of [[exact,title],[normalized,title.normalize('NFKC').trim().toLowerCase()]]){if(!map.has(key))map.set(key,[]);map.get(key).push(item);}
 }
 return {exact:[...exact].filter(([,items])=>items.length>1).map(([title,items])=>({title,items})),similar:[...normalized].filter(([,items])=>items.length>1&&new Set(items.map(titleOf)).size>1).map(([key,items])=>({key,items}))};
}
export function auditLlFans(selected,library,previous=[]) {
 const old=new Map(previous.map(item=>[String(item.song_id),item]));
 const incoming=new Set(selected.map(item=>String(item.song_id)));
 const libraryItem=track=>({id:track.id,title:track.title,projects:track.tagIds.map(id=>library.tags.find(tag=>tag.id===id)).filter(tag=>tag?.category==='企划').map(tag=>tag.name),performers:library.versions.filter(v=>v.trackId===track.id).map(v=>v.displayName)});
 const sourceItem=song=>({id:String(song.song_id),title:song.title,performer:song.performer.name,versionId:song.version_id,sourceUrl:song.source_url??`https://ll-fans.jp/data/song/${song.song_id}`});
 const changes={newSourceSongs:[],sourceUpdates:[],sourceMissing:previous.filter(item=>!excludedLlSongs.has(String(item.song_id))&&!incoming.has(String(item.song_id))).map(sourceItem),missingInLibrary:[],crossTitleMatches:[]};
 for(const song of selected){
  const id=`llfans:track:${song.song_id}`,prior=old.get(String(song.song_id));
  const target=findSourceTrack(library,id);
  if(!prior)changes.newSourceSongs.push(sourceItem(song));
  else{
   const value=item=>({title:item.title,versionId:String(item.version_id),performer:item.performer.name,series:item.series.map(s=>String(s.id)).sort()});
   const before=value(prior),after=value(song);
   const fields=Object.keys(after).filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key]));
   if(fields.length)changes.sourceUpdates.push({...sourceItem(song),fields,before,after});
  }
  if(!target)changes.missingInLibrary.push({...sourceItem(song),previouslyImported:!!prior});
  const matches=library.tracks.filter(track=>track.title===song.title&&track.id!==target?.id);
  if(matches.length)changes.crossTitleMatches.push({...sourceItem(song),linkedTrackId:target?.id??null,candidates:matches.map(libraryItem),decision:'同名只作为核对线索，不自动合并；结合企划、歌手和原唱来源区分作品与翻唱'});
 }
 return {changes,sourceDuplicates:duplicateTitles(selected.map(sourceItem)),libraryDuplicates:duplicateTitles(library.tracks.map(libraryItem))};
}
export async function writeAudit({sourceRoot,libraryPath,provenancePath,out}) {
 const read=async file=>{const text=(await readFile(file,'utf8')).replace(/^\uFEFF/,'');try{return JSON.parse(text);}catch{throw Error(`文件不是完整 JSON：${file}`);}};
 const download=await read(join(sourceRoot,'download-report.json'));
 const songs=await read(join(sourceRoot,'songs.raw.json'));
 if(download.endpoint!==ENDPOINT||!download.downloadComplete||songs.length!==download.apiTotal)throw Error('新接口采集必须完整成功后才能核对');
 const dictionary=(await read(join(sourceRoot,'artists.raw.json'))).data;
 const result=selectLlFans(songs,dictionary,download.finishedAt);
 const raw=await read(libraryPath),library=raw.data??raw;
 const previous=(await read(provenancePath)).map(item=>item.llfans).filter(Boolean);
 if(!previous.length)throw Error('缺少上次 LL 来源字段，不能将整个目录误报为新曲');
 const report={checkedAt:new Date().toISOString(),sourceAt:download.finishedAt,endpoint:ENDPOINT,libraryVersion:raw.version,sourceSongs:songs.length,sourceVersions:download.fetchedVersions,selectedSongs:result.selected.length,policyExcluded:result.excluded,selectionReviews:result.reviews,...auditLlFans(result.selected,library,previous)};
 await mkdir(out,{recursive:true});await writeFile(join(out,'audit.json'),JSON.stringify(report,null,2)+'\n');
 const lines=['# Love Live! 新接口更新与同名核对','',`来源：${ENDPOINT}；来源时间：${report.sourceAt}；曲库版本：${report.libraryVersion}`,'',`完整下载 ${report.sourceSongs} 首 / ${report.sourceVersions} 个版本，按现行规则选择 ${report.selectedSongs} 首。`,'',`来源新增 ${report.changes.newSourceSongs.length} 首，来源字段变化 ${report.changes.sourceUpdates.length} 首，来源消失 ${report.changes.sourceMissing.length} 首。`,'',`当前库缺失 ${report.changes.missingInLibrary.length} 首；来源完全同名 ${report.sourceDuplicates.exact.length} 组；当前库完全同名 ${report.libraryDuplicates.exact.length} 组；LL与其他曲目完全同名 ${report.changes.crossTitleMatches.length} 首。`,'','## 当前曲库缺失',''];
 for(const song of report.changes.missingInLibrary)lines.push(`- ${song.title}（LL ID ${song.id}）：${song.previouslyImported?'以前已导入，可能被人工删除，需核对恢复意图':'来源新曲'}；歌手：${song.performer}`);
 lines.push('','## LL来源同名组','');
 for(const group of report.sourceDuplicates.exact)lines.push(`- ${group.title}：${group.items.map(song=>`ID ${song.id} / ${song.performer}`).join('；')}`);
 lines.push('','## LL与当前曲库其他记录同名','');
 for(const song of report.changes.crossTitleMatches)lines.push(`- ${song.title}：LL ID ${song.id} / ${song.performer}；其他记录：${song.candidates.map(item=>`${item.projects.join('、')||'未标企划'} / ${item.performers.join('、')||'未标歌手'} / ${item.id}`).join('；')}`);
 lines.push('','## 当前曲库全部同名组','');
 for(const group of report.libraryDuplicates.exact)lines.push(`- ${group.title}：${group.items.map(item=>`${item.projects.join('、')||'未标企划'} / ${item.performers.join('、')||'未标歌手'} / ${item.id}`).join('；')}`);
 lines.push('','相近标题（仅全半角、首尾空格、大小写归一化）见 audit.json。相同标题不自动合并；不同企划/歌手可能是不同作品或翻唱，需原唱和来源证据确认。本报告不写数据库、不删除或合并歌曲。','');
 await writeFile(join(out,'AUDIT.md'),lines.join('\n'));
 return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const args=Object.fromEntries(process.argv.slice(2).map(arg=>{const index=arg.indexOf('=');if(!arg.startsWith('--')||index<0)throw Error('参数格式：--名称=路径');return [arg.slice(2,index),arg.slice(index+1)];}));
 for(const name of ['source','library','provenance'])if(!args[name])throw Error(`缺少 --${name}`);
 const r=await writeAudit({sourceRoot:args.source,libraryPath:args.library,provenancePath:args.provenance,out:args.out||'outputs/llfans-audit'});
 console.log(JSON.stringify({sourceSongs:r.sourceSongs,sourceVersions:r.sourceVersions,newSource:r.changes.newSourceSongs.length,updatedSource:r.changes.sourceUpdates.length,sourceMissing:r.changes.sourceMissing.length,missingInLibrary:r.changes.missingInLibrary,sourceDuplicateGroups:r.sourceDuplicates.exact.length,libraryDuplicateGroups:r.libraryDuplicates.exact.length,crossTitleMatches:r.changes.crossTitleMatches.length},null,2));
}
