// Generated from scripts/new-resource-rules.mjs
(function(){
const {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity} = window.NicokaraSearchRules;
const {inferVideoTags, inferSiblingVocalTags, screenVideoDurations} = window.NicokaraVocalTags;

function videoSourceTags(item) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value) ? value.map(tag => typeof tag === 'string' ? tag : tag.tag_name || tag.name || '').filter(Boolean) : String(value).split(/[,，;]/u).filter(Boolean);
}

function planSourceImport(tracks,item,versions=[]){
 const sourceTags=videoSourceTags(item);
 const candidates=tracks.filter(track=>track.id!=='unclassified-resources'&&track.title!=='未归类');
 const performerNames=new Map();for(const version of versions){if(!performerNames.has(version.trackId))performerNames.set(version.trackId,[]);performerNames.get(version.trackId).push(version.displayName);}
 return (item.parts?.length?item.parts:[{page:1,part:'',duration:item.duration}]).filter(part=>matchedKaraokeKeywords(item.title,part.part,...sourceTags).length>0).map(part=>{
  const matching=title=>candidates.filter(track=>[track.title,...track.aliases||[]].some(name=>matchesSongTitle(title,name,true,performerNames.get(track.id)||[])));
  const partMatches=matching(part.part);
  const matches=partMatches.length?partMatches:matching(item.title);
  return {part,trackId:matches.length===1?matches[0].id:null,candidateIds:matches.map(track=>track.id)};
 });
}

function prepareNewResourceParts(songName, item, selectedParts = null, performerNames = item.performerNames || []) {
  const all = item.parts?.length ? item.parts : [{page: 1, part: '', duration: item.duration}];
  const sourceTags = videoSourceTags(item);
  return (selectedParts || all).filter(part =>
    (matchesSongTitle(item.title, songName, true, performerNames) || matchesSongTitle(part.part, songName, true)) &&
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


function sourceCandidateQuery(item,part){const title=String(part?.part||'').trim();return !title||/^(?:(?:on|off)[ _-]*vocal|vocal|伴奏|原唱|原声|(?:现地)?mv|live|\d+月\d+日(?:\s*\(\d+\))?)$/iu.test(title)?item.title:title;}

window.NicokaraNewResources = {prepareNewResourceParts, tagNewResources, isExistingResource, videoSourceTags, planSourceImport, sourceImportCandidates, sourceCandidateQuery};
})();
