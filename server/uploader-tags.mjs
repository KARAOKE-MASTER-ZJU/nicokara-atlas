import {resolveMergedTagReferences} from './tag-merges.mjs';
export function enforceUploaderTags(data,previous=null) {
 const originals=new Map((previous?.videos||[]).map(v=>[v.id,v]));
 for(const video of data.videos){
  const old=originals.get(video.id);
  if(old){video.uploaderId=old.uploaderId??null;video.uploader=old.uploader||'';}
  video.tagIds=video.tagIds.filter(id=>!id.startsWith('uploader-'));
  if(!/^[1-9][0-9]*$/.test(String(video.uploaderId??'')))continue;
  const id=`uploader-${video.uploaderId}`;let tag=data.tags.find(t=>t.id===id);
  if(!tag){tag={id};data.tags.push(tag);}
  if(!tag.userEdited)Object.assign(tag,{name:video.uploader||`UID ${video.uploaderId}`,category:'UP主'});
  Object.assign(tag,{scope:'video',uploaderId:String(video.uploaderId)});
  video.tagIds.push(id);
 }
 resolveMergedTagReferences(data);
 const used=new Set(data.videos.flatMap(v=>v.tagIds));
 data.tags=data.tags.filter(t=>!t.id.startsWith('uploader-')||used.has(t.id)||t.mergedInto);
}
