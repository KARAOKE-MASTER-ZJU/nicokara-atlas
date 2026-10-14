// Generated from scripts/search-rules.mjs
(function(){
const KARAOKE_KEYWORDS = ['ニコカラ', '纯k', 'KTV', '投屏', '卡拉OK', 'カラオケ', 'ビリカラ'];
const normalize = value => String(value || '').normalize('NFKC').toLowerCase();
const compact = value => normalize(value).replace(/[\p{P}\p{S}\s_]+/gu, '');

const RESOURCE_BOUNDARY_THRESHOLD = 20;
const boundaryText = value => normalize(value).replace(/[‐‑‒–—―−－]/gu, '-').replace(/[⧸⁄∕]/gu, '/').replace(/[〜～]/gu, '~').replace(/[･·]/gu, '・').replace(/[’‘`]/gu, "'").replace(/[“”]/gu,'"').replace(/\s+/gu, ' ').replace(/\s*([()~・:])\s*/gu, '$1').trim();
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const BRACKET_CHARACTERS = '()[]{}【】「」『』《》〈〉〔〕〖〗〘〙〚〛';
const isBracket = character => Boolean(character) && BRACKET_CHARACTERS.includes(character);
function resourceIdentity(url) {
  try {const u=new URL(url);return `${u.pathname.match(/BV[a-zA-Z0-9]+/u)?.[0]||u.pathname}#${u.searchParams.get('p')||1}`;} catch{return String(url||'');}
}
function createPublishedBaseline(data) {
  const versions=new Map(data.versions.map(v=>[v.id,v.trackId]));
  return new Set(data.videos.map(v=>`${versions.get(v.songVersionId)}|${resourceIdentity(v.url)}`));
}
function classifyResource(resource, baseline=new Set()) {
  const {title,partTitle='',songName,trackId,url,aliases=[]}=resource;
  const protectedResource=baseline.has(`${trackId}|${resourceIdentity(url)}`);
  const matched=[songName,...aliases].filter(Boolean).some(name=>matchesSongTitle(title,name,true)||matchesSongTitle(partTitle,name,true));
  if(matched)return {status:'accepted',reason:'title-or-part-boundary',protectedResource};
  if(protectedResource)return {status:'accepted',reason:'published-association-preserved',protectedResource:true};
  if(compact(title).includes(compact(songName))||compact(partTitle).includes(compact(songName)))return {status:'review',reason:'ambiguous-name-or-boundary'};
  return {status:'excluded',reason:'no-song-name'};
}
function completeNameBoundary(title, songName, allowKanaTypo = false) {
  let song = boundaryText(songName);
  const quotePairs = new Map([['“','”'],['"','"'],['「','」'],['『','』']]);
  while (song.length > 2 && quotePairs.get(song[0]) === song.at(-1)) song = song.slice(1,-1).trim();
  const text = boundaryText(title);
  if (!song) return false;
  // Preserve letters/numbers and version suffixes. Only equivalent spelling
  // separators are flexible; repeated ! marks remain significant.
  let pattern='';
  for(let i=0;i<song.length;i++) {
    const ch=song[i];
    if(i>0&&(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(song[i-1])&&/[a-z0-9]/u.test(ch)||/[a-z0-9]/u.test(song[i-1])&&/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)))pattern+='[\\s]*';
    if (allowKanaTypo && /[ぁ-ゖァ-ヺー]/u.test(ch)) pattern+='[ぁ-ゖァ-ヺー]';
    else if (/[\s_]/u.test(ch)) pattern+='[\\s_]*';
    else if (ch==='"'||ch==="'") pattern+=`["']?`;
    else if (ch==='×') pattern+='[×x]';
    else if (ch===':'||ch==='・') pattern+='[:_・]?';
    else if ((ch==='!'||ch==='?'||ch==='.'||ch==='~') && i===song.length-1 && song[i-1]!==ch) pattern+=`${escapePattern(ch)}?`;
    else pattern+=escapePattern(ch);
  }
  const candidates=[...text.matchAll(new RegExp(pattern,'gu'))];
  // Locate the complete name first: punctuation belonging to it is never split.
  for (const occurrence of candidates) {
    if (allowKanaTypo) {
      const expected=[...compact(song)], actual=[...compact(occurrence[0])];
      if (actual.length !== expected.length) continue;
      const wrong=expected.map((ch,index)=>[ch,actual[index]]).filter(([a,b])=>a!==b);
      if (wrong.length !== 1 || !wrong.every(([a,b])=>/[ぁ-ゖァ-ヺー]/u.test(a) && /[ぁ-ゖァ-ヺー]/u.test(b))) continue;
    }
    const start=occurrence.index;
    let before = text.slice(0, start).trim();
    const remainder=text.slice(start+occurrence[0].length);
    const after = remainder.trim();
    // Square metadata blocks do not determine the song's spelling.
    before = before.replace(/^(?:\s*(?:[【[][^】\]]*[】\]]|《[^》]*》))+\s*/u, '').trim();
    before=before.replace(/^(?:[「『"](?:ニコカラ|カラオケ|[^"」』]*ktv[^"」』]*)[」』"]|\((?:on|off)(?: vocal)?\))\s*/u,'').trim();
    before=before.replace(/^\d+(?:st|nd|rd|th)?\s*单(?:曲)?\s*/u,'').trim();
    const quoted = /[「『“"]$/u.test(before) && /^[」』”"]/u.test(after) || /^[【[]$/u.test(before) && /^[】\]]/u.test(after);
    const short=[...compact(song)].length<=2;
    const prefix = !before || isBracket(before.at(-1)) || /[-|]$/u.test(before) || /\s\/\s*$/u.test(text.slice(0,start));
    // A hyphen immediately followed by a digit is not an artist separator (r-906).
    const description=/^(?:full[ ._-]*(?:ver(?:sion)?|版)|(?:covered?\s+)?by\b|cover\b|anime\b|live(?:\b|版)|on[ _-]*vocal\b|off[ _-]*vocal\b|vocal\b|ins\b|日语字幕|卡拉ok|ktv字幕|完整版|修车曲|应援|动画|武道馆)/u.test(after);
    const projectSuffix=/^(?:bang[ _]*dream!?|(?:tv)?动画第[一二三四五六七八九十\d]+季(?:插曲|主题曲|片头曲|片尾曲))(?:\s*\(\s*(?:on|off)[ _-]*vocal\s*(?:[&/]\s*(?:on|off)[ _-]*vocal)?\s*\))?$/u.test(after);
    const suffix = !after || isBracket(after[0]) || /[-/|]$/u.test(song) || /^[【[(「『"]/u.test(after) || /^[!?]+(?:$|\s*[【[(「『"])/u.test(after) || /^[/|]/u.test(after) || /^-(?!\d)/u.test(after) ||
      /^_?\s*(?:on|off)(?:\s*[&/]\s*(?:on|off))?[ _-]*vocal\b/u.test(after) || (!short && /^\s/u.test(remainder) && (description||projectSuffix));
    if ((quoted || prefix && suffix) &&
        !(short && /^[-.・]/u.test(after) && /^-(?:\d|[a-z](?:[.・-]|$))/u.test(after))) return true;
  }
  return false;
}
function matchesSongTitle(title, songName, forceBoundary = false, performerNames = [], allowKanaTypo = true) {
  if (performerNames.length && matchesCreditedSongTitle(title, songName, performerNames)) return true;
  if (performerNames.length && matchesLeadingCredit(title, songName, performerNames)) return true;
  const song = compact(songName);
  if (!song) return false;
  const exact = !forceBoundary && [...song].length > 2 ? compact(title).includes(song) : completeNameBoundary(title, songName);
  if (exact) return true;
  return allowKanaTypo && [...song].length >= 6 && /[ぁ-ゖァ-ヺー]/u.test(song) && completeNameBoundary(title, songName, true);
}

function matchesLeadingCredit(title,songName,performerNames){
 let text=boundaryText(title).replace(/^(?:(?:【[^】]*】|\[[^\]]*\]|《[^》]*》)\s*)+/u,'');
 // These prefixes are explicit context, not approximate song-name matches.
 const credits=[...performerNames,'BanG Dream!','BanG Dream'].map(compact).filter(n=>n.length>=3);
 let removed=false;
 for(let pass=0;pass<2;pass++){
  let end=0;
  for(let i=1;i<=Math.min(text.length,100);i++)if(credits.includes(compact(text.slice(0,i)))&&/^[\s\-/|:]/u.test(text.slice(i))){end=i;break;}
  if(!end)break;
  text=text.slice(end).replace(/^[\s\-/|:]+/u,'').replace(/^\d+(?:st|nd|rd|th)?\s*单(?:曲)?\s*/u,'');removed=true;
 }
 return removed&&completeNameBoundary(text,songName);
}

function matchesCreditedSongTitle(title, songName, performerNames) {
  const text = boundaryText(title), song = boundaryText(songName);
  if (!song) return false;
  const index = text.indexOf(song);
  if (index < 0) return false;
  const before = text.slice(0,index).replace(/(?:【[^】]*】|\[[^\]]*\]|《[^》]*》)/gu,'').replace(/[【】[\]《》「」『』()]/gu,'').trim();
  if (before) return false;
  let after = text.slice(index+song.length);
  if (!/^\s/u.test(after)) return false;
  after=after.trim().replace(/^(?:小组\s*|by\s+)/u,'');
  const performer = performerNames.map(boundaryText).filter(Boolean).sort((a,b)=>b.length-a.length).find(name=>after.startsWith(name)&&(!after[name.length]||/[\s【[(]/u.test(after[name.length])));
  if (!performer) return false;
  after=after.slice(performer.length).trim();
  after=after.replace(/(?:【[^】]*】|\[[^\]]*\])/gu,'').trim();
  after=after.replace(/^(?:[一二三四五六七八九十\d]+单(?:曲)?|第[一二三四五六七八九十\d]+张单曲)\s*/u,'');
  return !after || /^\(\s*(?:on|off)\s*vocal\s*(?:[&/]\s*(?:on|off)\s*vocal)?\s*\)$/u.test(after);
}

function matchedKaraokeKeywords(...fields) {
  return KARAOKE_KEYWORDS.filter(keyword => fields.some(field => compact(field).includes(compact(keyword))));
}

function acceptsSearchRow(row, forceBoundary = false) {
  return (matchesSongTitle(row['标题'], row['歌曲名'], forceBoundary === true) || matchesSongTitle(row['分P标题'], row['歌曲名'], true)) &&
    matchedKaraokeKeywords(row['标题'], row['分P标题'], row['标签']).length > 0;
}

function filterSearchRows(rows, {publishedLibrary}={}) {
  const baseline=publishedLibrary?createPublishedBaseline(publishedLibrary):new Set();
  const canonical=new Map((publishedLibrary?.tracks||[]).map(t=>[normalize(t.title).trim(),t]));
  return rows.filter(row=>{
    if(!matchedKaraokeKeywords(row['标题'],row['分P标题'],row['标签']).length)return false;
    const track=canonical.get(normalize(row['歌曲名']).trim());
    return classifyResource({title:row['标题'],partTitle:row['分P标题'],songName:row['歌曲名'],trackId:track?.id,url:row.URL},baseline).status==='accepted';
  });
}

function songSearchVariants(songName) {
  const original=String(songName).normalize('NFKC').trim();
  const forms=new Set([original,original.replace(/\s+/gu,'')]);
  for (const base of [...forms]) {
    const chars=[...base];
    for(let i=1;i<chars.length;i++) {
      if(!/[ァ-ヺ]/u.test(chars[i-1]))continue;
      const replacements=chars[i]==='ー'?['ウ','オ']:['ウ','オ'].includes(chars[i])?['ー']:[];
      for(const replacement of replacements)forms.add(chars.slice(0,i).join('')+replacement+chars.slice(i+1).join(''));
    }
  }
  return [...forms].filter(Boolean);
}

window.NicokaraSearchRules = {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity, songSearchVariants};
})();
