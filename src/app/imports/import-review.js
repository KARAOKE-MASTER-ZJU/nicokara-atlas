// Generated from shared/rules/import-review.mjs
(function(){
// Shared pure rules for browser recording and scheduled source imports.
const reviewTag='song-title-review';
const key=value=>String(value||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
function sourceTrack(data,id){
 const matches=data.tracks.filter(t=>t.id===id||(t.additionalIds||[]).includes(id));
 if(matches.length>1)throw Error('来源歌曲关联不唯一，请核对');
 return matches[0];
}
function candidates(data,track){
 const names=new Set([track.title,...track.aliases||[]].map(key).filter(Boolean));
 return data.tracks.filter(t=>t.id!==track.id&&[t.title,...t.aliases||[]].some(n=>names.has(key(n))));
}
function append(data,track){
 const existing=sourceTrack(data,track.id);if(existing)return existing;
 const matches=candidates(data,track);
 if(matches.length){
  if(!data.tags.some(t=>t.id===reviewTag))data.tags.push({id:reviewTag,name:'同名待核对',category:'特殊',scope:'track',aliases:[],status:'active'});
  track.importReview={status:'pending',candidateIds:matches.map(t=>t.id)};
  track.tagIds=[...new Set([reviewTag,...track.tagIds])];
 }
 data.tracks.push(track);return track;
}
function resolve(data,id,targetId=null){
 const source=data.tracks.find(t=>t.id===id);
 if(source?.importReview?.status!=='pending')throw Error('该歌曲已处理或不存在，请刷新核对列表');
 if(!targetId){source.importReview={...source.importReview,status:'separate'};source.tagIds=source.tagIds.filter(id=>id!==reviewTag);return source;}
 const target=data.tracks.find(t=>t.id===targetId);
 if(!target||target.id===source.id||target.importReview?.status==='pending'||!candidates(data,source).some(t=>t.id===target.id))throw Error('请选择已确认的同名歌曲；待核对候选需先选择独立保留');
 target.additionalIds=[...new Set([...target.additionalIds||[],source.id,...source.additionalIds||[]])];
 target.aliases=[...new Set([...target.aliases,...source.aliases,source.title])].filter(n=>n!==target.title);
 target.tagIds=[...new Set([...target.tagIds,...source.tagIds])].filter(id=>id!==reviewTag);
 target.mergedTrackRecords=[...target.mergedTrackRecords||[],JSON.parse(JSON.stringify(source))];
 for(const v of data.versions)if(v.trackId===source.id)v.trackId=target.id;
 data.tracks.splice(data.tracks.indexOf(source),1);return target;
}
window.NicokaraImportReview = {append, sourceTrack, candidates, resolve, reviewTag};
})();
