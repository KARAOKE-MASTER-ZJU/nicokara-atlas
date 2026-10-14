// Generated from scripts/new-resource-rules.mjs
(function(){
const {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity, songSearchVariants} = window.NicokaraSearchRules;
const {inferVideoTags, inferSiblingVocalTags, screenVideoDurations} = window.NicokaraVocalTags;

function videoSourceTags(item) {
  const value = item.tags ?? item.tag ?? item.videoTags ?? [];
  return Array.isArray(value) ? value.map(tag => typeof tag === 'string' ? tag : tag.tag_name || tag.name || '').filter(Boolean) : String(value).split(/[,，;]/u).filter(Boolean);
}

// Match the song field, never a later artist, franchise or source tag. Exact
// known titles outrank typo guesses; same-name songs need identity evidence.
function primarySongField(title,tracks,artists=new Set(),creditTags=new Set(),allowExtendedCredit=true){
 let text=String(title||'').normalize('NFKC').replace(/[‐‑‒–—―−－]/gu,'-').trim().replace(/^(?:自用|卡拉OK字幕|纯K\/(?:on|off) vocal)\s*/iu,'');
 const namesSong=value=>tracks.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(n).length>=3&&sourceCandidateKey(value).includes(sourceCandidateKey(n))));
 text=text.replace(/^(?:on|off)[ _-]*(?:vocal|vocla|v)\s*/iu,'');
 const stripMarker=value=>value.replace(/^(?:(?:ニコカラ|カラオケ|ビリカラ|ktv|纯k(?:投屏)?|卡拉ok(?:字幕)?)\s*[/|-]?\s*)+/iu,'');
 const artistCredit=value=>{
  const name=String(value).replace(/\([^)]*\)/gu,'').trim();
  if(artists.has(sourceCandidateKey(name)))return true;
  const pieces=name.split(/\s*×\s*|\s+[xX]\s+/u).filter(Boolean);
  return pieces.length>1&&pieces.some(p=>artists.has(sourceCandidateKey(p)))&&!pieces.some(p=>!artists.has(sourceCandidateKey(p))&&tracks.some(t=>sourceCandidateKey(t.title)===sourceCandidateKey(p)));
 };
 while(true){
  text=stripMarker(text);
  const block=text.match(/^[【[「『《"]([^】\]」』》"]+)[】\]」』》"]\s*/u);
  if(!block)break;
  const rest=text.slice(block[0].length);
  const creditedBlock=block[1].match(/^(.+?)\s*[/|]\s*(.+)$/u);
  if(creditedBlock){
   const [left,right]=creditedBlock.slice(1);
   if(artistCredit(right)&&tracks.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(n)===sourceCandidateKey(left))))return left;
   if(artistCredit(left)&&tracks.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(n)===sourceCandidateKey(right))))return right;
  }
  // Quotes may be part of the actual title: "UNIONS" Road is not metadata.
  if(tracks.some(t=>[t.title,...t.aliases||[]].some(name=>sourceCandidateKey(name).length>sourceCandidateKey(block[1]).length&&sourceCandidateKey(name).startsWith(sourceCandidateKey(block[1]))&&matchesSongTitle(text,name,true,[],false))))break;
  const artistBlock=artistCredit(block[1]);
  const otherSong=artistBlock&&tracks.some(t=>[t.title,...t.aliases||[]].some(name=>sourceCandidateKey(name)!==sourceCandidateKey(block[1])&&matchesSongTitle(rest,name,true,[],false)));
  if(!otherSong&&tracks.some(t=>[t.title,...t.aliases||[]].some(name=>sourceCandidateKey(name)===sourceCandidateKey(block[1]))))return block[1];
  if(/^[「『《"]/u.test(block[0])&&!artistBlock&&!matchedKaraokeKeywords(block[1]).length&&/^[-/|]/u.test(rest))return block[1];
  text=text.slice(block[0].length);
 }
 text=text.replace(/^自用\s*/u,'').replace(/^动画\s*(?:《[^》]+》|.{1,80}?)\s+(?:op|ed|插曲|片头曲|片尾曲)\d*\s+/iu,'');
 text=stripMarker(text);
 text=text.replace(/^(?:op|ed)\d*\s*[-:|]+\s*/iu,'');
 const opening=text.match(/^(.{1,100}?(?:(?<![a-z])(?:op|ed)\d*|片头曲|片尾曲|插曲|角色歌))\s*(?:完整版)?\s*[-:|]?\s+(.+)$/iu);
 const headCredit=text.match(/^(.*?)\s*(?:-(?!\d)|[/|])\s*(.+)$/u);
 const leadingText=headCredit&&(artistCredit(headCredit[1])||creditTags.has(sourceCandidateKey(headCredit[1]))&&!namesSong(headCredit[1]))?headCredit[2]:text;
 const leadingSong=tracks.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(leadingText).startsWith(sourceCandidateKey(n))&&matchesSongTitle(leadingText,n,true,[],false)));
 // The explicit OP/ED song field is authoritative even if that song is not
 // registered. Do not mistake a registered franchise title for its theme song.
 if(allowExtendedCredit&&opening&&!leadingSong)text=opening[2];
 text=text.replace(/^世界计划\s*多彩舞台\s*(?:\d{4}年愚人节限定\s*)?/u,'');
 const quotedCredit=text.match(/^(.*?)\s*[「『“"《]([^」』”"》]+)[」』”"》]/u);
 if(quotedCredit){
  const prefix=quotedCredit[1].replace(/(?:\([^)]*\)|\d+(?:st|nd|rd|th)?单(?:曲)?(?:cd)?|主打曲|插入歌|插曲|完整版|动画mv|音乐视频)\s*/giu,'').trim();
  const quotedSong=tracks.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(n)===sourceCandidateKey(quotedCredit[2])));
  const karaokeHeading=/^(?:(?:【[^】]*(?:ニコカラ|纯k|ktv|カラオケ)[^】]*】|\[[^\]]*(?:ニコカラ|纯k|ktv|カラオケ)[^\]]*\])|ニコカラ\s*)/iu.test(String(title));
  const structuralCredit=allowExtendedCredit&&quotedSong&&(!prefix||karaokeHeading&&/^[\p{L}\p{N} .&^×'’#!+-]{1,60}$/u.test(prefix)&&!namesSong(prefix)&&!/(?:合集|串烧|参考|致敬|原曲|改编|original|from|album|全曲|視聴|ランキング|歌枠|歌って|カラオケで)/iu.test(prefix));
  if(artistCredit(prefix)||structuralCredit||/(?:\b(?:op|ed)\d*|(?:OP|ED)\d*|片头曲|片尾曲|插曲|插入歌|主打曲|カラオケ(?:で)?|(?:生で)?歌う|翻唱|カバー)\s*(?:完整版)?$/u.test(quotedCredit[1]))return quotedCredit[2];
 }
 text=text.replace(/[【[《『「].*$/u,'').trim();
 const key=sourceCandidateKey(text);
 const creditedSplit=text.match(/^(.*?)\s*(?:-(?!\d)|[/|])\s*(.+)$/u);
 if(creditedSplit&&artistCredit(creditedSplit[1]))return creditedSplit[2];
 const leading=tracks.flatMap(t=>[t.title,...t.aliases||[]]).filter(name=>key.startsWith(sourceCandidateKey(name))&&matchesSongTitle(text,name,true,[],false)).sort((a,b)=>sourceCandidateKey(b).length-sourceCandidateKey(a).length)[0];
 if(leading)return leading;
 const formatted=tracks.flatMap(t=>[t.title,...t.aliases||[]]).filter(name=>{
  const spelling=String(name).normalize('NFKC').replace(/[‐‑‒–—―−－]/gu,'-').replace(/_/gu,' ');
  return text.toLowerCase().startsWith(spelling.toLowerCase())&&/^\s/u.test(text.slice(spelling.length))&&resourceFormatLabel(text.slice(spelling.length));
 }).sort((a,b)=>b.length-a.length)[0];
 if(formatted)return formatted;
 const split=text.match(/^(.*?)\s*(?:-(?!\d)|[/|])\s*(.+)$/u);
 if(split){
  const [left,right]=split.slice(1);
  const named=value=>tracks.some(t=>[t.title,...t.aliases||[]].some(n=>matchesSongTitle(value,n,true,[],false)));
  const leftNamesSong=namesSong(left);
  // A structurally separated, unregistered cover artist is still a credit.
  // Never skip a left-hand known song to reach a later song or franchise tag.
  const credited=artists.has(sourceCandidateKey(left))||allowExtendedCredit&&(creditTags.has(sourceCandidateKey(left))||/(?:\bcover\b|カバー|翻唱)/iu.test(text))&&!artistCredit(right)&&!leftNamesSong&&!named(left)&&named(right);
  return credited?right:left;
 }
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
function planSourceImport(tracks,item,versions=[],{allowPageFallback=true}={}){
 const sourceTags=videoSourceTags(item);
 const strongSubtitleMarker=/ニコカラ|ビリカラ|纯k|ktv\s*字幕|卡拉ok\s*字幕|カラオケ\s*字幕/iu.test([item.title,...sourceTags].join(' '));
 const unmarkedPerformance=!strongSubtitleMarker&&/カラオケで|カラオケ配信|カラオケ生放送|歌枠|歌唱王|カラオケバトル|カラオケ状態|ランキング/iu.test(item.title);
 const candidates=tracks.filter(track=>track.id!=='unclassified-resources'&&track.title!=='未归类');
 const strictParts=(item.parts?.length||1)>10;
 const performerNames=new Map();for(const version of versions){if(!performerNames.has(version.trackId))performerNames.set(version.trackId,[]);performerNames.get(version.trackId).push(version.displayName);}
 const artists=new Set(versions.flatMap(v=>String(v.displayName||'').split(/[、，,]/u)).map(sourceCandidateKey).filter(Boolean));
 const creditTags=new Set();for(const tag of sourceTags){
  const key=sourceCandidateKey(tag);
  if(key.length>=2&&!resourceFormatLabel(tag)&&!matchedKaraokeKeywords(tag).length&&!candidates.some(t=>[t.title,...t.aliases||[]].some(n=>sourceCandidateKey(n)===key)))creditTags.add(key);
 }
 const matchedFields=new Map();
 const matching=title=>{
   if(matchedFields.has(title))return matchedFields.get(title);
   const field=primarySongField(title,candidates,artists,creditTags,!unmarkedPerformance),key=sourceCandidateKey(field);
   const exactFor=value=>candidates.map(track=>({track,names:[track.title,...track.aliases||[]].filter(name=>matchesSongTitle(value,name,true,performerNames.get(track.id)||[],false))})).filter(entry=>entry.names.length);
   const original=exactFor(field),exact=original.length?original:exactFor(field.replace(/_/gu,' '));
   const found=exact.length?exact:candidates.map(track=>({track,names:[track.title,...track.aliases||[]].flatMap(songSearchVariants).filter(name=>key.includes(sourceCandidateKey(name))&&matchesSongTitle(field,name,true,performerNames.get(track.id)||[],false))})).filter(entry=>entry.names.length);
   if(!found.length){matchedFields.set(title,[]);return [];}
   const position=entry=>Math.min(...entry.names.map(name=>key.indexOf(sourceCandidateKey(name))).filter(index=>index>=0));
   const first=Math.min(...found.map(position));
   const result=found.filter(entry=>position(entry)===first).map(entry=>entry.track);
   matchedFields.set(title,result);return result;
  };
 const namedPageSongs=new Set();
 if(strictParts){
  for(const track of matching(item.title))namedPageSongs.add(track.id);
  for(const part of item.parts){
   if(sourceCandidateQuery({...item,title:null},part)===null)continue;
   const query=sourceCandidateQuery(item,part),matches=matching(part.part);
   for(const track of matches.length?matches:matching(query))namedPageSongs.add(track.id);
  }
 }
 return (item.parts?.length?item.parts:[{page:1,part:'',duration:item.duration}]).filter(part=>matchedKaraokeKeywords(item.title,part.part,...sourceTags).length>0).map(part=>{
  const query=sourceCandidateQuery(item,part),rawPartMatches=matching(part.part);
  const caption=String(query===item.title?part.part:query||'').normalize('NFKC').replace(/(?:\s+|_+|\()(?:on|off)(?:[ _-]*vocal)?\s*\)?\s*$/iu,'').replace(/(?:\s+|_+)(?:原唱|伴奏|和声)\s*$/u,'').trim();
  const queryMatches=matching(query===item.title?caption:query);
  const partMatches=rawPartMatches.length?rawPartMatches:queryMatches.length?queryMatches:matching(caption);
  const parentMatches=matching(item.title);
  const technical=/_(?:x26[45]|h26[45]|(?:[a-z]{2}_)?lyrics|ニコカラメーカー\d*出力|(?:\d+)?(?:nicokaraoutput|yurika出力)(?:[\w_]*))/iu.test(String(part.part||''))||/^[^\r\n]{1,12}(?:音源|音频)$/u.test(String(part.part||''))||/^.{1,12}\d{8,}[_-]\d+$/u.test(String(part.part||''));
  const core=sourceCandidateKey(caption);
  const translatedLabel=core.length>=3&&[...String(item.title).matchAll(/[（(]([^）)]+)[）)]/gu)].some(m=>sourceCandidateKey(m[1]).includes(core));
  const collection=/合集|串烧|メドレー|medley|collection|歌单|playlist/iu.test(item.title);
  const strictCollection=strictParts&&(collection||namedPageSongs.size>1);
  const format=resourceFormatLabel(part.part);
  const pageCredit=String(query||'').normalize('NFKC').match(/^(.{2,80}?)\s+[-–—/|]\s+(.+)$/u);
  const otherPageTitle=pageCredit&&!technical&&!format&&!resourceFormatLabel(pageCredit[2])&&parentMatches.length===1&&![parentMatches[0].title,...parentMatches[0].aliases||[]].some(n=>sourceCandidateKey(n)&&sourceCandidateKey(pageCredit[2]).includes(sourceCandidateKey(n)));
  const fallback=allowPageFallback&&!strictCollection&&!collection&&!otherPageTitle&&parentMatches.length===1&&(!strictParts||technical||translatedLabel||format&&!unmarkedPerformance);
  const parentPageLabel=query===item.title&&sourceCandidateQuery({...item,title:null},part)===null;
  const matches=strictCollection?(parentPageLabel?[]:partMatches):query===item.title?parentMatches:partMatches.length?partMatches:fallback?parentMatches:partMatches;
  const context=[item.title,item.description||item.desc||'',...sourceTags].join(' ');
  const credited=matches.filter(track=>performerEvidence(track,context,versions));
  const selected=matches.length>1?(credited.length===1?credited[0]:null):matches[0];
  const creditField=String(item.title||'').replace(/^(?:(?:【[^】]*】|\[[^\]]*\]|「(?:ニコカラ|カラオケ|卡拉OK字幕|シャニマス)」)\s*)+/u,'');
  const explicitCredit=/covered?\s+by|(?:\/|[-–—])\s*[\p{L}]|[」”"]\s*[\p{L}]|[《『【][^》』】]*(?:op|ed)\d*/iu.test(creditField);
  const confident=selected&&(!explicitCredit||projectEvidence(selected,context)||performerEvidence(selected,context,versions));
  return {part,trackId:confident?selected.id:null,candidateIds:matches.map(track=>track.id)};
 });
}

// The global association decision already validates the song field, page and
// karaoke marker. Do not reject it again with a different title parser.
function prepareAssignedResourceParts(trackId,item,plan){
 const all=item.parts?.length?item.parts:[{page:1,part:'',duration:item.duration}];
 const sourceTags=videoSourceTags(item);
 return plan.filter(entry=>entry.trackId===trackId).map(({part})=>({...part,sourceTags,url:`https://www.bilibili.com/video/${item.bvid}/${all.length>1?`?p=${Number(part.page)||1}`:''}`}));
}

function prepareNewResourceParts(songName, item, selectedParts = null, performerNames = item.performerNames || []) {
  const all = item.parts?.length ? item.parts : [{page: 1, part: '', duration: item.duration}];
  const sourceTags = videoSourceTags(item);
  const parsedPages=new Set(planSourceImport([{id:'source-target',title:songName}],item,performerNames.map(displayName=>({trackId:'source-target',displayName})),{allowPageFallback:false}).filter(p=>p.trackId==='source-target').map(p=>Number(p.part.page)||1));
  return (selectedParts || all).filter(part =>
    (all.length<=10||sourceCandidateQuery({...item,title:null},part)!==null) &&
    (all.length<=10&&matchesSongTitle(sourceCandidateQuery(item,part), songName, true, performerNames,false)||parsedPages.has(Number(part.page)||1)) &&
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
 const title=String(part?.part||'').trim().replace(/(?:_\d+)?_(?:\d*nicokaraoutput|yurika出力)[\w_]*$/iu,'').replace(/_(?:x26[45]|h26[45]|(?:[a-z]{2}_)?lyrics|ニコカラメーカー\d*出力|bilibili|\d+out)(?:\s*\(\d+\))?$/iu,'').replace(/[-_]k(?:[-_](?:on|off))?(?:[_-]\d+)?$/iu,'').replace(/^(.{1,12})\d{8,}[_-]\d+$/u,'$1');
 // Strip wrappers and separators only for recognizing a page's format label.
 // A song name plus a format label must still match the page's own song.
 const label=title.normalize('NFKC').toLowerCase().replace(/[【】[\]()（）「」『』]/gu,' ').replace(/[+/_|.\-\s]+/gu,' ').trim();
 const token='(?:on|off|vocal|vol|full|ver|version|live|cd|mv|ins|inst|instrumental|chorus|ハモリ|official|tv|anime|pitch|midi|piano|sub|virtual|pjsk|ktv|原唱|原声|伴奏|和声|字幕|无字幕|无|假名|假音|注音|罗马音|罗马字|音源|音频|原曲|混剪|封面|剧场版|动画版|版|ニコカラ|自用|\\d+(?:st|nd|rd|th)|p\\d+)';
 const formatOnly=!!label&&new RegExp(`^(?:${token}\\s*)+$`,'u').test(label);
 const exportLabel=item.parts?.length===1&&/^(?:(?:render|export|output|video)[_. -](?:\d+[_. -]*)+(?:final|[ab]\d*)?|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:studio_video_)?\d{13}(?:\.mp4)?|img_\d{4}|final_sub|videoplayback|序列\s*\d+)$/iu.test(title);
 const symbolLabel=!!title&&/^[\p{P}\p{S}\s]+$/u.test(title);
 const makerLabel=/^\d+月\d+日(?:\s*\(\d+\))?[_\s-]*ニコカラメーカー\d*出力$/u.test(title.normalize('NFKC'));
 return !title||formatOnly||exportLabel||symbolLabel||makerLabel||/^(?:(?:full[ _-]*ver[ _-]*)?\.?(?:(?:on|off)(?:[ _-]*vocal)?|vocal)[\s_]*(?:live|\([^)]*\))?|伴奏(?:[（(][^）)]*[）)])?|原唱|原声|字幕|假名|假名注音|和声|无字幕|ニコカラ|(?:现地)?mv|live|nicovideo[-_].*|_avs.*|\d+月\d+日(?:\s*\(\d+\))?)$/iu.test(title)?item.title:title;
}

// Only explicit audio, subtitle and rendering vocabulary can describe a page
// without naming its song. A free-form tail is never discarded as a version.
function resourceFormatLabel(value){
 const label=String(value||'').normalize('NFKC').toLowerCase()
  .replace(/[【】[\]()（）「」『』＜＞<>]/gu,' ')
  .replace(/(?:[+\-±]\s*\d+\s*(?:key|キー)?|(?:key|キー)\s*[+\-±]?\d+)/giu,' pitch ')
  .replace(/\d+(?:mix|d)|master\d*|mdx\d+[a-z]?/giu,' mix ')
  .replace(/[+&/_|.\-\s]+/gu,' ').trim();
 const token='(?:on|off|vocal|vocla|voice|v|with|without|no|only|backing|vocals|chorus|コーラスあり|コーラスなし|男性キー|女性キー|リン抜き|キー|pitch|mix|full|short|tv|size|ver|version|live|cd|mv|amv|pv|pcs|original|karaoke|instrumental|ins|inst|visualizer|ハモリ|ニコカラ|プロセカ|sekai|原唱|原声|伴奏|和声|人声|字幕|假名|注音|罗马音|罗马字|合|分|有|无|带|保留|部分|纯|旧版|彩蛋版|原key|降调版|分轨降调|男调|女调|ai消音|静态图片|静态封面版|官方mv版|官方动态歌词版|动画伴奏|自用|仅封面|封面|纯享版|无字幕纯享版|替换原曲|音乐替换|字幕简化|补全漏音|hi[ ]?res源|并排对比|原版|歌姬计划|\\d+)';
 return !!label&&new RegExp(`^(?:${token}\\s*)+$`,'u').test(label);
}

window.NicokaraNewResources = {prepareNewResourceParts, prepareAssignedResourceParts, tagNewResources, isExistingResource, videoSourceTags, planSourceImport, sourceImportCandidates, sourceCandidateQuery};
})();
