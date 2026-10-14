// Generated from scripts/new-resource-rules.mjs
(function(){
const {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity} = window.NicokaraSearchRules;
const {inferVideoTags, inferSiblingVocalTags, screenVideoDurations} = window.NicokaraVocalTags;

function videoSourceTags(item) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value) ? value.map(tag => typeof tag === 'string' ? tag : tag.tag_name || tag.name || '').filter(Boolean) : String(value).split(/[,，;]/u).filter(Boolean);
}

// Match the song field, never a later artist, franchise or source tag. Exact
// known titles outrank typo guesses; same-name songs need identity evidence.
function primarySongField(title,tracks,artists=new Set()){
 let text=String(title||'').normalize('NFKC').trim().replace(/^(?:自用|卡拉OK字幕|纯K\/(?:on|off) vocal)\s*/iu,'');
 while(true){
  const block=text.match(/^[【[「『《"]([^】\]」』》"]+)[】\]」』》"]\s*/u);
  if(!block)break;
  const rest=text.slice(block[0].length);
  const artistBlock=artists.has(sourceCandidateKey(block[1]));
  const otherSong=artistBlock&&tracks.some(t=>[t.title,...t.aliases||[]].some(name=>sourceCandidateKey(name)!==sourceCandidateKey(block[1])&&matchesSongTitle(rest,name,true,[],false)));
  if(!otherSong&&tracks.some(t=>[t.title,...t.aliases||[]].some(name=>sourceCandidateKey(name)===sourceCandidateKey(block[1]))))return block[1];
  text=text.slice(block[0].length);
 }
 text=text.replace(/^自用\s*/u,'').replace(/^动画\s*(?:《[^》]+》|.{1,80}?)\s+(?:op|ed|插曲|片头曲|片尾曲)\d*\s+/iu,'');
 const quotedCredit=text.match(/^(.*?)\s*[「『“"]([^」』”"]+)[」』”"]/u);
 if(quotedCredit&&artists.has(sourceCandidateKey(quotedCredit[1])))return quotedCredit[2];
 text=text.replace(/[【[《『「].*$/u,'').trim();
 const key=sourceCandidateKey(text);
 const creditedSplit=text.match(/^(.*?)\s*[-/|]\s*(.+)$/u);
 if(creditedSplit&&artists.has(sourceCandidateKey(creditedSplit[1])))return creditedSplit[2];
 const leading=tracks.flatMap(t=>[t.title,...t.aliases||[]]).filter(name=>key.startsWith(sourceCandidateKey(name))&&matchesSongTitle(text,name,true,[],false)).sort((a,b)=>sourceCandidateKey(b).length-sourceCandidateKey(a).length)[0];
 if(leading)return leading;
 const split=text.match(/^(.*?)\s*[-/|]\s*(.+)$/u);
 if(split){const credited=artists.has(sourceCandidateKey(split[1]));return credited?split[2]:split[1];}
 return text;
}
function performerEvidence(track,context,versions){
 const text=sourceCandidateKey(context);
 return versions.filter(v=>v.trackId===track.id).flatMap(v=>String(v.displayName||'').split(/[、，,]/u)).some(name=>sourceCandidateKey(name).length>=2&&text.includes(sourceCandidateKey(name)));
}
function projectEvidence(track,context){
 if(track.id.startsWith('fujiwarahaji:'))return /偶像大师|アイドルマスター|アイマス|idol(?:m[@＠]ster|master)|シャニマス|シャイニーカラーズ|ミリオン|シンデレラ|学マス|学園アイドル|765|side[ _-]*m/iu.test(context);
 if(track.id.startsWith('llfans:'))return /love[ _]*live|lovelive|ラブライブ|aqours|liella|μ's|蓮ノ空|虹ヶ咲|莲之空/iu.test(context);
 if(track.id.startsWith('bestdori:'))return /bang[ _]*dream|バンドリ|邦邦|roselia|poppin.?party|mygo/iu.test(context);
 return true;
}
function planSourceImport(tracks,item,versions=[]){
 const sourceTags=videoSourceTags(item);
 const candidates=tracks.filter(track=>track.id!=='unclassified-resources'&&track.title!=='未归类');
 const performerNames=new Map();for(const version of versions){if(!performerNames.has(version.trackId))performerNames.set(version.trackId,[]);performerNames.get(version.trackId).push(version.displayName);}
 const artists=new Set(versions.flatMap(v=>String(v.displayName||'').split(/[、，,]/u)).map(sourceCandidateKey));
 return (item.parts?.length?item.parts:[{page:1,part:'',duration:item.duration}]).filter(part=>matchedKaraokeKeywords(item.title,part.part,...sourceTags).length>0).map(part=>{
  const matching=title=>{
   const field=primarySongField(title,candidates,artists),key=sourceCandidateKey(field);
   const found=candidates.map(track=>({track,names:[track.title,...track.aliases||[]].filter(name=>matchesSongTitle(field,name,true,performerNames.get(track.id)||[],false))})).filter(entry=>entry.names.length);
   if(!found.length)return [];
   const position=entry=>Math.min(...entry.names.map(name=>key.indexOf(sourceCandidateKey(name))).filter(index=>index>=0));
   const first=Math.min(...found.map(position));
   return found.filter(entry=>position(entry)===first).map(entry=>entry.track);
  };
  const partMatches=matching(part.part);
  const matches=sourceCandidateQuery(item,part)===item.title?matching(item.title):partMatches;
  const context=[item.title,item.description||item.desc||'',...sourceTags].join(' ');
  const credited=matches.filter(track=>performerEvidence(track,context,versions));
  const selected=matches.length>1?(credited.length===1?credited[0]:null):matches[0];
  const creditField=String(item.title||'').replace(/^(?:(?:【[^】]*】|\[[^\]]*\]|「(?:ニコカラ|カラオケ|卡拉OK字幕|シャニマス)」)\s*)+/u,'');
  const explicitCredit=/covered?\s+by|(?:\/|[-–—])\s*[\p{L}]|[」”"]\s*[\p{L}]|[《『【][^》』】]*(?:op|ed)\d*/iu.test(creditField);
  const confident=selected&&(!explicitCredit||projectEvidence(selected,context)||performerEvidence(selected,context,versions));
  return {part,trackId:confident?selected.id:null,candidateIds:matches.map(track=>track.id)};
 });
}

function prepareNewResourceParts(songName, item, selectedParts = null, performerNames = item.performerNames || []) {
  const all = item.parts?.length ? item.parts : [{page: 1, part: '', duration: item.duration}];
  const sourceTags = videoSourceTags(item);
  return (selectedParts || all).filter(part =>
    matchesSongTitle(sourceCandidateQuery(item,part), songName, true, performerNames,false) &&
    matchedKaraokeKeywords(item.title, part.part, ...sourceTags).length > 0
  ).map(part => ({...part, sourceTags, url: `https://www.bilibili.com/video/${item.bvid}/${all.length > 1 ? `?p=${Number(part.page) || 1}` : ''}`}));
}

function tagNewResources(added, existing = [], songNames = []) {
  // Never mutate existing records, including sibling pages and their tag arrays.
  for (const video of added) video.tagIds = inferVideoTags(video.sourceTitle ?? video.title, video.sourcePartTitle || '', video.url, songNames);
  const context = [...existing, ...added].map(video => ({...video, tagIds: [...(video.tagIds || [])]}));
  inferSiblingVocalTags(context);
  const byId = new Map(context.map(video => [video.id, video]));
  for (const video of added) video.tagIds = byId.get(video.id).tagIds;
  for (const video of added) if (!video.tagIds.some(id=>id==='on'||id==='off')) video.tagIds.push('vocal-unmarked');
  screenVideoDurations(added);
}

function isExistingResource(url, existing) {
  return existing.some(video => resourceIdentity(video.url) === resourceIdentity(url));
}

function sourceCandidateKey(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
        .replace(/[（(][^）)]*(?:vocal|ハモリ|伴奏|原声|原聲)[^）)]*[）)]/giu, '')
        .replace(/[\p{P}\p{S}\s_]+/gu, '');
}

function sourceCandidateSimilarity(left, right) {
    if (!left || !right) return 0;
    if (left === right) return 1;
    if (left.includes(right) || right.includes(left)) return .9;
    const a = [...left], b = [...right];
    if (Math.min(a.length, b.length) < 3 || Math.max(a.length, b.length) > 200) return 0;
    let previous = Array.from({length:b.length + 1}, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) current[j] = Math.min(current[j-1]+1, previous[j]+1, previous[j-1]+(a[i-1] === b[j-1] ? 0 : 1));
        previous = current;
    }
    return 1 - previous[b.length] / Math.max(a.length, b.length);
}

function sourceCandidateAllowed(query,track) {
    const title=sourceCandidateKey(track.title);
    return [...title].length!==1||sourceCandidateKey(query)===title;
}
function sourceImportCandidates(tracks,query) {
    const key = sourceCandidateKey(query);
    if (!key) return [];
    return tracks.filter(track=>track.id!=='unclassified-resources'&&track.title!=='未归类'&&sourceCandidateAllowed(query,track)).map(track => {
        const names = [track.title];
        let score = 0, matchedName = '';
        names.forEach(name => { const similarity = sourceCandidateSimilarity(key, sourceCandidateKey(name)); if (similarity > score) {score = similarity; matchedName = name;} });
        const matchedKey = sourceCandidateKey(matchedName);
        const kind = key === matchedKey ? '精确匹配' : matchedKey.includes(key) || key.includes(matchedKey) ? '包含匹配' : '模糊匹配';
        return {track, score, matchedName, kind};
    }).filter(candidate => candidate.score >= .55).sort((a,b) => b.score - a.score || a.track.title.localeCompare(b.track.title)).slice(0,20);
}


function sourceCandidateQuery(item,part){
 const title=String(part?.part||'').trim();
 // Strip wrappers and separators only for recognizing a page's format label.
 // A song name plus a format label must still match the page's own song.
 const label=title.normalize('NFKC').toLowerCase().replace(/[【】[\]()（）「」『』]/gu,' ').replace(/[+/_|.\-\s]+/gu,' ').trim();
 const token='(?:on|off|vocal|vol|full|ver|version|live|cd|mv|inst|instrumental|chorus|ハモリ|official|tv|anime|pitch|midi|piano|sub|原唱|原声|伴奏|和声|字幕|无字幕|假名|假音|注音|罗马音|罗马字|音源|音频|原曲|混剪|版|ニコカラ|自用|\\d+(?:st|nd|rd|th)|p\\d+)';
 const formatOnly=!!label&&new RegExp(`^(?:${token}\\s*)+$`,'u').test(label);
 const exportLabel=item.parts?.length===1&&/^(?:render|export|output)[_. -](?:\d+[_. -]*)+(?:final|[ab]\d*)?$/iu.test(title);
 const makerLabel=/^\d+月\d+日(?:\s*\(\d+\))?[_\s-]*ニコカラメーカー\d*出力$/u.test(title.normalize('NFKC'));
 return !title||formatOnly||exportLabel||makerLabel||/^(?:(?:full[ _-]*ver[ _-]*)?\.?(?:(?:on|off)(?:[ _-]*vocal)?|vocal)[\s_]*(?:live|\([^)]*\))?|伴奏(?:[（(][^）)]*[）)])?|原唱|原声|字幕|假名|假名注音|和声|无字幕|ニコカラ|(?:现地)?mv|live|nicovideo[-_].*|_avs.*|\d+月\d+日(?:\s*\(\d+\))?)$/iu.test(title)?item.title:title;
}

window.NicokaraNewResources = {prepareNewResourceParts, tagNewResources, isExistingResource, videoSourceTags, planSourceImport, sourceImportCandidates, sourceCandidateQuery};
})();
