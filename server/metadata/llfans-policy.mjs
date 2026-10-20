import {jointSong} from '../../scripts/metadata/llfans-policy.mjs';
import {llFansSingerKey} from '../../scripts/metadata/llfans-singers.mjs';
import {findSourceTrack} from './import-review.mjs';
const unique=items=>[...new Set(items)];
const notes=(...items)=>unique(items.filter(Boolean)).join('\n\n');
export function applyLlLibraryPolicy(library) {
 const report={removedTracks:[],removedVersions:[],mergedTracks:[],mergedVersions:[],itemRemaps:[]};
 const radio=library.tracks.find(t=>t.id==='llfans:track:625');
 if(radio){
  const versions=library.versions.filter(v=>v.trackId===radio.id),ids=new Set(versions.map(v=>v.id));
  if(library.videos.some(v=>ids.has(v.songVersionId)))throw Error('广播体操已有资源，需先核对资源去向；拒绝自动删除');
  report.removedTracks.push(radio.id);report.removedVersions.push(...ids);
  library.tracks=library.tracks.filter(t=>t!==radio);library.versions=library.versions.filter(v=>!ids.has(v.id));
 }
 const llId=`llfans:track:${jointSong.llId}`,fujiId=`fujiwarahaji:music:${jointSong.fujiId}`;
 const target=findSourceTrack(library,llId)||findSourceTrack(library,fujiId);
 if(!target)return report;
 const other=findSourceTrack(library,fujiId);
 if(other&&other!==target){
  target.additionalIds=unique([...(target.additionalIds||[]),other.id,...(other.additionalIds||[])]);
  target.aliases=unique([...target.aliases,...other.aliases,other.title]).filter(name=>name!==target.title);
  target.tagIds=unique([...target.tagIds,...other.tagIds]);target.note=notes(target.note,other.note);
  target.mergedTrackRecords=[...(target.mergedTrackRecords||[]),structuredClone(other)];
  for(const version of library.versions)if(version.trackId===other.id)version.trackId=target.id;
  library.tracks=library.tracks.filter(track=>track!==other);
  report.mergedTracks.push(other.id);report.itemRemaps.push({from:other.id,to:target.id});
 }
 target.additionalIds=unique([...(target.additionalIds||[]),llId,fujiId]).filter(id=>id!==target.id);
 const llVersion=`llfans:selected:${jointSong.llId}`,fujiVersion=`fujiwarahaji:associated:${jointSong.fujiId}`;
 let version=library.versions.find(v=>v.id===llVersion||(v.additionalIds||[]).includes(llVersion))||library.versions.find(v=>v.id===fujiVersion);
 if(!version){version={id:llVersion,trackId:target.id,displayName:'',note:'',tagIds:[]};library.versions.push(version);}
 const secondary=library.versions.find(v=>v!==version&&(v.id===fujiVersion||(v.additionalIds||[]).includes(fujiVersion)));
 if(secondary){
  version.additionalIds=unique([...(version.additionalIds||[]),secondary.id,...(secondary.additionalIds||[])]);
  version.tagIds=unique([...version.tagIds,...secondary.tagIds]);version.note=notes(version.note,secondary.note);
  version.mergedVersionRecords=[...(version.mergedVersionRecords||[]),structuredClone(secondary)];
  for(const video of library.videos)if(video.songVersionId===secondary.id)video.songVersionId=version.id;
  library.versions=library.versions.filter(v=>v!==secondary);
  report.mergedVersions.push(secondary.id);report.itemRemaps.push({from:secondary.id,to:version.id});
 }
 version.additionalIds=unique([...(version.additionalIds||[]),llVersion,fujiVersion]).filter(id=>id!==version.id);
 version.trackId=target.id;version.displayName=jointSong.performers.join('、');
 const singers=jointSong.performers.map(name=>{
  let tag=library.tags.find(t=>!t.mergedInto&&t.scope==='songVersion'&&['performer','歌手/乐队'].includes(t.category)&&t.name===name);
  if(!tag){tag={id:`performer-llfans:${llFansSingerKey(name)}`,name,category:'performer',scope:'songVersion',aliases:[],status:'active'};library.tags.push(tag);}
  return tag.id;
 });
 version.tagIds=unique([...version.tagIds.filter(id=>{const tag=library.tags.find(t=>t.id===id);return !id.startsWith('performer-')&&!['performer','歌手/乐队'].includes(tag?.category);}),...singers]);
 const attribution=`七人阵容依据：${jointSong.source}`;
 if(!version.note.includes(attribution))version.note=notes(version.note,attribution);
 return report;
}
export async function remapLlPolicyReferences(client,library,report) {
 const removed=[...report.removedTracks,...report.removedVersions];
 if(removed.length)await client.query('UPDATE metadata_entities SET library_entity_id=NULL WHERE library_entity_id=ANY($1::text[])',[removed]);
 for(const {from,to} of report.itemRemaps){
  await client.query('INSERT INTO user_favorites(profile_id,item_id,created_at) SELECT profile_id,$2,created_at FROM user_favorites WHERE item_id=$1 ON CONFLICT DO NOTHING',[from,to]);
  await client.query('DELETE FROM user_favorites WHERE item_id=$1',[from]);
  await client.query('UPDATE metadata_entities SET library_entity_id=$2 WHERE library_entity_id=$1',[from,to]);
 }
 const track=findSourceTrack(library,`fujiwarahaji:music:${jointSong.fujiId}`);
 const version=library.versions.find(v=>v.id===`fujiwarahaji:associated:${jointSong.fujiId}`||(v.additionalIds||[]).includes(`fujiwarahaji:associated:${jointSong.fujiId}`));
 if(track)await client.query('UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1',[`fujiwarahaji:music:${jointSong.fujiId}`,track.id]);
 if(version)await client.query('UPDATE metadata_entities SET library_entity_id=$2 WHERE id=$1',[`fujiwarahaji:associated:${jointSong.fujiId}`,version.id]);
}
