import {createHash} from 'node:crypto';
import {findSourceTrack} from './import-review.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex').slice(0,24);
const key=value=>value.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
// Reviewed cross-project work: Bestdori 765 is the Liella! song already in llfans.
const reviewedLinks=[{sourceId:'bestdori:music:765',title:'START!! True dreams',trackId:'llfans:track:337',credit:"Poppin'Party"}];
export function applyBandoriCoverPerformers(data,full){
 const report={addedVersions:0,linkedVersions:0,matchedTracks:0,missingCredits:[],unmatchedTracks:[]};
 const coverIds=new Set(data.tags.filter(t=>t.id==='bandori-cover'||(t.name==='邦多利翻唱'&&t.scope==='track')).map(t=>t.id));
 const matched=new Set(),performers=new Map(full.performers.map(p=>[p.id,p]));
 for(const sourceTrack of full.tracks){
  const reviewed=reviewedLinks.find(link=>link.title===sourceTrack.title&&(sourceTrack.sources||[]).some(s=>s.id===link.sourceId)&&full.versions.some(v=>v.trackId===sourceTrack.id&&v.performerIds.map(id=>performers.get(id)?.name).join('、')===link.credit));
  const track=findSourceTrack(data,sourceTrack.id)||(reviewed&&data.tracks.find(t=>t.id===reviewed.trackId&&t.title===reviewed.title));
  if(!track||!track.tagIds.some(id=>coverIds.has(id))||sourceTrack.typeConflict||sourceTrack.songType==='original')continue;
  matched.add(track.id);
  for(const source of full.versions.filter(v=>v.trackId===sourceTrack.id)){
   const credits=source.performerIds.map(id=>performers.get(id));
   const evidence=(source.sources||[]).filter(s=>['bestdori','moenotes'].includes(s.source)&&s.id&&s.url?.startsWith('https://'));
   if(!credits.length||credits.some(p=>!p?.name?.trim())||!evidence.length){report.missingCredits.push({trackId:track.id,sourceVersionId:source.id,title:track.title});continue;}
   const name=credits.map(p=>p.name).join('、');
   let version=data.versions.find(v=>v.trackId===track.id&&v.bandoriCoverSource?.versionId===source.id);
   if(version)continue; // Preserve subsequent manual edits on a source-linked version.
   version=data.versions.find(v=>v.trackId===track.id&&!v.originalArtistSource&&key(v.displayName||'')===key(name));
   if(!version){
    const id='bandori-cover-version:'+hash(`${track.id}:${source.id}`);
    if(data.versions.some(v=>v.id===id))throw Error('Bandori cover version ID collision');
    const tagIds=credits.map(p=>{
     const existing=data.tags.filter(t=>!t.mergedInto&&t.scope==='songVersion'&&(t.id.startsWith('performer-')||['performer','歌手/乐队'].includes(t.category))&&key(t.name)===key(p.name));
     if(existing.length>1)throw Error(`Ambiguous performer tag: ${p.name}`);
     if(existing.length)return existing[0].id;
     const id='performer-bandori:'+hash(key(p.name));
     if(data.tags.some(t=>t.id===id))throw Error('Bandori performer tag ID collision');
     data.tags.push({id,name:p.name,scope:'songVersion',category:'歌手/乐队',sidebarScope:'song',sidebarGroup:'歌手/乐队',aliases:p.aliases||[]});return id;
    });
    version={id,trackId:track.id,displayName:name,note:'',tagIds};data.versions.push(version);report.addedVersions++;
   }else report.linkedVersions++;
   version.bandoriCoverSource={versionId:source.id,trackId:sourceTrack.id,performerNames:credits.map(p=>p.name),sources:evidence};
  }
 }
 report.matchedTracks=matched.size;
 report.unmatchedTracks=data.tracks.filter(t=>t.tagIds.some(id=>coverIds.has(id))&&!matched.has(t.id)).map(t=>({id:t.id,title:t.title}));
 return report;
}
