import {createHash} from 'node:crypto';

const key=value=>String(value||'').normalize('NFKC').trim().toLowerCase();
const unknown=new Set(['未添加','未标注','未知','待确认演唱者']);
const performer=tag=>tag&&!tag.mergedInto&&tag.scope==='songVersion'&&(tag.id.startsWith('performer-')||['performer','歌手/乐队'].includes(tag.category)||tag.sidebarGroup==='歌手/乐队');
const missing=(data,version)=>!version.originalArtistSource&&(!version.displayName?.trim()||unknown.has(version.displayName.trim()))&&!version.tagIds.some(id=>{const tag=data.tags.find(t=>t.id===id);return performer(tag)&&!unknown.has(tag.name);});

// The manifest is reviewed against explicit 原唱 cells, never collaboration credits.
// Apply only to the observed source identity and a still-empty version.
export function applyBandoriOriginalCredits(data,manifest,at=new Date().toISOString()){
 const report={updated:[],skipped:[],createdTags:0};
 for(const entry of manifest.entries){
  const track=data.tracks.find(t=>t.id===entry.trackId);
  const version=data.versions.find(v=>v.id===entry.versionId&&v.trackId===entry.trackId);
  if(!track||track.title!==entry.title||!track.tagIds.some(id=>id==='bandori-cover'||data.tags.some(t=>t.id===id&&t.name==='邦多利翻唱'&&t.scope==='track'))||!version){report.skipped.push({title:entry.title,reason:'歌曲、版本或翻唱标签已变化'});continue;}
  if(!missing(data,version)){report.skipped.push({title:entry.title,reason:'已有歌手信息或来源证据，保留现有填写'});continue;}
  if(!entry.artistNames?.length||entry.artistNames.some(n=>!n.trim()||unknown.has(n))||!entry.sourceCredit||!entry.sourceUrl.startsWith('https://zh.moegirl.org.cn/'))throw Error('Invalid reviewed original-credit evidence');
  const matches=entry.artistNames.map(name=>data.tags.filter(t=>performer(t)&&!unknown.has(t.name)&&[t.name,...t.aliases||[]].some(n=>key(n)===key(name))));
  if(matches.some(tags=>tags.length>1)){report.skipped.push({title:entry.title,reason:'原唱名称对应多个已有标签，待核对'});continue;}
  const ids=entry.artistNames.map((name,index)=>{
   if(matches[index].length)return matches[index][0].id;
   const id='performer-moegirl:'+createHash('sha256').update(key(name)).digest('hex').slice(0,24);
   if(data.tags.some(t=>t.id===id))throw Error('Original-credit tag ID collision');
   data.tags.push({id,name,scope:'songVersion',category:'歌手/乐队',sidebarScope:'song',sidebarGroup:'歌手/乐队',aliases:[]});report.createdTags++;return id;
  });
  version.tagIds=[...new Set([...version.tagIds.filter(id=>{const tag=data.tags.find(t=>t.id===id);return id!=='performer-unadded'&&!(performer(tag)&&unknown.has(tag.name));}),...ids])];
  version.displayName=ids.map(id=>data.tags.find(t=>t.id===id).name).join('、');
  version.originalArtistSource={provider:'moegirl',selectedAt:at,artists:ids.map(id=>({id,name:data.tags.find(t=>t.id===id).name})),evidence:[{type:'original-credit',url:entry.sourceUrl,title:entry.title,sourceTitle:entry.sourceTitle,sourceCredit:entry.sourceCredit}]};
  report.updated.push({title:track.title,versionId:version.id,artist:version.displayName});
 }
 return report;
}
