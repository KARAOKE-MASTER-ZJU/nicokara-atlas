// Generated from scripts/new-resource-rules.mjs
(function(){
const {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity} = window.NicokaraSearchRules;
const {inferVideoTags, inferSiblingVocalTags, screenVideoDurations} = window.NicokaraVocalTags;

const canonical = value => String(value || '').normalize('NFKC').replace(/[‐‑‒–—―−－]/gu, '-').trim();
const keyOf = value => canonical(value).toLowerCase().replace(/[\p{P}\p{S}\s_]+/gu, '');

// Build once per video; tracks/aliases can be edited in place in the browser.
function catalogFor(tracks, versions) {
 const byTrack = new Map();
 for (const version of versions) {
  if (!byTrack.has(version.trackId)) byTrack.set(version.trackId, []);
  byTrack.get(version.trackId).push(version);
 }
 const names = tracks.filter(t => t.id !== 'unclassified-resources' && t.title !== '未归类').flatMap(track =>
  [track.title, ...(track.aliases || [])].filter(Boolean).map(name => ({track, name, key:keyOf(name)})));
 const artists = new Set(versions.flatMap(v => String(v.displayName || '').split(/[、，,]/u)).map(keyOf).filter(Boolean));
 return {byTrack, names, artists};
}

function cleanResourceCaption(value) {
 return canonical(value)
  .replace(/(?:_\d+)?_(?:\d*nicokaraoutput|yurika出力)[\w_]*$/iu, '')
  .replace(/_(?:x26[45]|h26[45]|(?:[a-z]{2}_)?lyrics|ニコカラメーカー\d*出力|bilibili|\d+out)(?:\s*\(\d+\))?$/iu, '')
  .replace(/[-_]k(?:[-_](?:on|off))?(?:[_-]\d+)?$/iu, '')
  .replace(/^(.{1,12})\d{8,}[_-]\d+$/u, '$1').trim();
}

function resourceFormatLabel(value) {
 const label = canonical(value).toLowerCase().replace(/[【】[\]()「」『』＜＞<>]/gu, ' ')
  .replace(/(?:[+\-±]\s*\d+\s*(?:key|キー)?|(?:key|キー)\s*[+\-±]?\d+)/giu, ' pitch ')
  .replace(/\d+(?:mix|d)|master\d*|mdx\d+[a-z]?/giu, ' mix ')
  .replace(/[+&/_|.\-\s]+/gu, ' ').trim();
 const token = '(?:on|off|vocal|vocla|voice|v|with|without|no|only|backing|vocals|chorus|コーラスあり|コーラスなし|男性キー|女性キー|リン抜き|キー|pitch|mix|mixed|full|short|tv|size|ver|version|live|cd|mv|amv|pv|pcs|original|karaoke|instrumental|ins|inst|visualizer|ハモリ|ニコカラ|プロセカ|sekai|原唱|原声|伴奏|和声|人声|字幕|假名|假音|注音|罗马音|罗马字|音源|音频|原曲|合|分|有|无|带|保留|部分|纯|旧版|彩蛋版|原key|降调版|分轨降调|男调|女调|ai消音|静态图片|静态封面版|官方mv版|官方动态歌词版|动画伴奏|自用|仅封面|封面|纯享版|无字幕纯享版|替换原曲|音乐替换|字幕简化|补全漏音|hi[ ]?res源|并排对比|原版|歌姬计划|版|\\d+(?:st|nd|rd|th)?|p\\d+)';
 return !!label && new RegExp(`^(?:${token}\\s*)+$`, 'u').test(label);
}

function nameMatches(value, catalog) {
 const text = cleanResourceCaption(value), key = keyOf(text);
 const found = catalog.names.filter(entry => entry.key && key.includes(entry.key) && (
  matchesSongTitle(text, entry.name, true, catalog.byTrack.get(entry.track.id)?.map(v => v.displayName) || [], false) ||
  canonical(text).toLowerCase().startsWith(canonical(entry.name).toLowerCase()) && resourceFormatLabel(text.slice(canonical(entry.name).length))
 ));
 if (!found.length) return [];
 const first = Math.min(...found.map(entry => key.indexOf(entry.key)));
 const leading = found.filter(entry => key.indexOf(entry.key) === first);
 const longest = Math.max(...leading.map(entry => entry.key.length));
 return [...new Map(leading.filter(entry => entry.key.length === longest).map(entry => [entry.track.id, entry.track])).values()];
}

function songField(value, catalog) {
 let text = cleanResourceCaption(value).replace(/^(?:自用|卡拉OK字幕|纯K\/(?:on|off) vocal)\s*/iu, '');
 const result = (field, structured = false) => ({matches:nameMatches(field, catalog), structured, field});
 const exact = catalog.names.filter(n => n.key === keyOf(text) && matchesSongTitle(text,n.name,true,[],false));
 if (exact.length) return result(text);
 if(resourceFormatLabel(text))return result('');
 const artist = value => catalog.artists.has(keyOf(value.replace(/\([^)]*\)/gu, '')));
 const stripMarker = value => value.replace(/^(?:(?:ニコカラ|カラオケ|ビリカラ|ktv|纯k(?:投屏)?|卡拉ok(?:字幕)?)\s*[/|-]?\s*)+/iu, '');
 text = text.replace(/^(?:on|off)[ _-]*(?:vocal|vocla|v)\s*/iu, '');
 while (true) {
  text = stripMarker(text.replace(/^[】\]]+\s*/u,''));
  const block = text.match(/^[【[「『《"]([^】\]」』》"]+)[】\]」』》"]\s*/u);
  if (!block) break;
  const rest = text.slice(block[0].length);
  // Preserve names such as "UNIONS" Road and franchise/title roles around OP/ED.
  if (catalog.names.some(n => n.key.length > keyOf(block[1]).length && keyOf(text).startsWith(n.key) && matchesSongTitle(text,n.name,true,[],false))) break;
  if (!artist(block[1]) && nameMatches(block[1], catalog).length && !/^(?:op|ed)\d*\b/iu.test(rest)) return result(block[1],!!rest&&!resourceFormatLabel(rest)&&/^(?:[-/|]|[\p{L}\p{N}])/u.test(rest));
  if (/^[「『《"]/u.test(block[0]) && !artist(block[1]) && !matchedKaraokeKeywords(block[1]).length && /^[-/|]/u.test(rest)) return result(block[1], true);
  text = rest;
 }
 text = stripMarker(text.replace(/^(?:\([^)]*\)\s*|自用\s*)+/u, ''));
 const opening = text.match(/^.{1,100}?(?:(?<![a-z])(?:op|ed)\d*|片头曲|片尾曲|插曲|角色歌)\s*(?:完整版)?\s*[-:|]?\s+(.+)$/iu);
 if (opening && !resourceFormatLabel(opening[1])) return result(opening[1], true);
 const quoted = text.match(/^(.*?)\s*[「『“"《]([^」』”"》]+)[」』”"》]/u);
 if (quoted && (artist(quoted[1]) || !nameMatches(quoted[1],catalog).length)) return result(quoted[2], true);
 text = text.replace(/[【[《『「].*$/u, '').trim();
 // A complete catalogue name (including its hyphens) wins before credit splitting.
 const full = nameMatches(text, catalog);
 if (full.some(t => [t.title,...t.aliases || []].some(n => keyOf(text) === keyOf(n) || /[-/]/u.test(canonical(n))&&keyOf(text).startsWith(keyOf(n))))) return result(text);
 const split = text.match(/^(.+?)\s+(?:[-/|])\s+(.+)$/u) || text.match(/^(.+?)\s*[/|]\s*(.+)$/u) || text.match(/^(.+?)\s*-(?!\d)\s*(.+)$/u);
 if (split) {
  const [left,right] = split.slice(1), a = nameMatches(left,catalog), b = nameMatches(right,catalog);
  if (resourceFormatLabel(text) && !full.length) return result('');
  if (resourceFormatLabel(right) && a.length) return result(left);
  if(a.length&&b.length&&artist(left)&&artist(right))return {matches:[...new Map([...a,...b].map(t=>[t.id,t])).values()],structured:true,field:text,ambiguous:true};
  if (artist(left) && b.length) return result(right,true);
  if (artist(right) && a.length) return result(left,true);
  // Evaluate both orientations. Two plausible song fields remain ambiguous.
  if (a.length && b.length) return {matches:[...new Map([...a,...b].map(t=>[t.id,t])).values()],structured:true,field:text,ambiguous:true};
  if (b.length && !artist(right)) return result(right,true);
  if (a.length && !artist(left)) return result(left,true);
  return {matches:[],structured:true,field:text};
 }
 return result(text);
}

function performerMention(context, displayName) {
 const text = canonical(context).toLowerCase();
 return String(displayName || '').split(/[、，,]/u).some(name => {
  const normalized = canonical(name).toLowerCase();
  if (keyOf(normalized).length < 2 || normalized === '待确认演唱者') return false;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s*');
  // Word boundaries also protect short names, e.g. Ai inside kawaii.
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,'iu').test(text);
 });
}

function evidenceWinner(entries, contexts, names) {
 for (const context of contexts) {
  const supported = entries.filter(entry => names(entry).some(name => performerMention(context,name)));
  if (supported.length === 1) return supported[0];
  if (supported.length > 1) return null;
 }
 return null;
}

function projectEvidence(track, context) {
 if (track.id.startsWith('fujiwarahaji:')) return /偶像大师|アイドルマスター|アイマス|idol(?:m[@＠]ster|master)|シャニマス|シャイニーカラーズ|ミリオン|シンデレラ|学マス|学園アイドル|765|side[ _-]*m/iu.test(context);
 if (track.id.startsWith('llfans:')) return /love[ _]*live|lovelive|ラブライブ|aqours|liella|μ's|蓮ノ空|虹ヶ咲|莲之空/iu.test(context);
 if (track.id.startsWith('bestdori:')) return /bang[ _]*dream|バンドリ|邦邦|roselia|poppin.?party|mygo/iu.test(context);
 return true;
}

function planResourceAttribution(tracks, item, versions = []) {
 const tags = Array.isArray(item.tags) ? item.tags.map(t=>typeof t==='string'?t:t.tag_name||t.name||'') : String(item.tag || item.videoTags || '').split(/[,，;]/u);
 if (item.metadataComplete === false || !item.parts?.length) return [];
 const catalog = catalogFor(tracks, versions), parent = songField(item.title,catalog);
 const auxiliary = [item.description || item.desc || '',...tags].join(' ');
 const parentSong = parent.ambiguous ? null : parent.matches.length === 1 ? parent.matches[0] : evidenceWinner(parent.matches,[item.title,auxiliary],t=>(catalog.byTrack.get(t.id)||[]).map(v=>v.displayName));
 const strictParts = item.parts.length >= 20 && !parentSong;
 return item.parts.filter(part=>matchedKaraokeKeywords(item.title,part.part,...tags).length).map(part => {
  const page = songField(part.part,catalog), contexts = [part.part || '',item.title || '',auxiliary];
  const placeholder = /正片.*(?:下|后|下一)[pPＰ]|(?:下一|下个|下一个|次の)[pPＰ]|预告|預告|试看|試看/iu.test(part.part || '');
  let matches = page.matches, reason = 'part-title';
  if (placeholder) {matches=parent.matches;reason='placeholder';}
  else if (page.ambiguous) reason='ambiguous-song';
  else if (!matches.length && !strictParts && parentSong && !page.structured) {matches=[parentSong];reason='main-title';}
  else if (!matches.length && page.structured) {matches=parent.matches;reason='uncertain-part-credit';}
  else if (!matches.length && !strictParts && parent.matches.length) {matches=parent.matches;reason='ambiguous-song';}
  const selected = matches.length===1 ? matches[0] : evidenceWinner(matches,contexts,t=>(catalog.byTrack.get(t.id)||[]).map(v=>v.displayName));
  const candidateIds = matches.map(t=>t.id);
  const review = code => ({part,trackId:null,versionId:null,candidateIds,status:'review',reason:code});
  if(parentSong&&page.matches.length&&!page.matches.some(t=>t.id===parentSong.id)){
   return {...review('conflicting-song'),candidateIds:[...new Set([parentSong.id,...candidateIds])]};
  }
  if (placeholder || page.ambiguous || reason==='uncertain-part-credit') return review(reason);
  if(parent.ambiguous&&!page.matches.length)return review('ambiguous-song');
  if (!selected) return {part,trackId:null,versionId:null,candidateIds,status:matches.length?'review':'unmatched',reason:matches.length?'ambiguous-song':'no-song-name'};
  const identityContext = contexts.join(' ');
  const explicitCredit=/covered?\s+by|[」”"\]]\s*[\p{L}]|[《『【][^》』】]*(?:op|ed)\d*/iu.test([item.title,part.part].join(' '));
  if ((page.structured || parent.structured || explicitCredit) && !projectEvidence(selected,identityContext) && !contexts.some(c=>(catalog.byTrack.get(selected.id)||[]).some(v=>performerMention(c,v.displayName)))) return review('identity-conflict');
  const songVersions = catalog.byTrack.get(selected.id) || [];
  const version = songVersions.length===1 ? songVersions[0] : evidenceWinner(songVersions,contexts,v=>[v.displayName]);
  if (songVersions.length>1 && !version) return review('ambiguous-version');
  return {part,trackId:selected.id,versionId:version?.id || null,candidateIds,status:'matched',reason};
 });
}


function videoSourceTags(item) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value) ? value.map(tag => typeof tag === 'string' ? tag : tag.tag_name || tag.name || '').filter(Boolean) : String(value).split(/[,，;]/u).filter(Boolean);
}

function planSourceImport(tracks,item,versions=[]) {
 return planResourceAttribution(tracks,{...item,tags:videoSourceTags(item)},versions);
}

// All consumers use the same attribution result; URL preparation cannot veto it.
function prepareAssignedResourceParts(trackId,item,plan) {
 const sourceTags=videoSourceTags(item);
 return plan.filter(entry=>entry.trackId===trackId && entry.status==='matched').map(({part,versionId})=>({...part,versionId,sourceTags,url:`https://www.bilibili.com/video/${item.bvid}/${item.parts.length>1?`?p=${Number(part.page)||1}`:''}`}));
}

function prepareNewResourceParts(songName,item,selectedParts=null,performerNames=item.performerNames||[]) {
 const plan=planSourceImport([{id:'source-target',title:songName}],item,performerNames.map(displayName=>({trackId:'source-target',displayName})));
 const selected=selectedParts&&new Set(selectedParts.map(p=>Number(p.page)||1));
 return prepareAssignedResourceParts('source-target',item,plan).filter(p=>!selected||selected.has(Number(p.page)||1));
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


function sourceCandidateQuery(item,part) {
 const title=cleanResourceCaption(part?.part);
 return !title||resourceFormatLabel(title)||/^(?:\d+月\d+日(?:\s*\(\d+\))?|现地mv|nicovideo[-_].*|_avs.*)$/iu.test(title)?item.title:title;
}

window.NicokaraNewResources = {prepareNewResourceParts, prepareAssignedResourceParts, tagNewResources, isExistingResource, videoSourceTags, planSourceImport, sourceImportCandidates, sourceCandidateQuery};
})();
