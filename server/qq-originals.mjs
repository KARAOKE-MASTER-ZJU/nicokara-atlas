const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const specialVersion = value => /remix|instrumental|カラオケ|off.?vocal|\blive\b|伴奏|纯音乐/i.test(value);

export function qqCandidates(title, aliases, songs) {
  const names = new Set([title, ...aliases].map(normalize).filter(Boolean));
  const groups = new Map();
  for (const song of songs) {
    const name = song.name || song.title;
    if (!names.has(normalize(name)) || specialVersion(`${name} ${song.subtitle || ''}`) || !/^[a-zA-Z0-9]+$/.test(song.mid || '')) continue;
    const artists = (song.singer || []).filter(a => (a.mid || a.id) && a.name).map(a => ({id:String(a.mid || a.id), name:a.name}));
    if (!artists.length || artists.length !== song.singer.length) continue;
    const key = artists.map(a => a.id).sort().join(',');
    const candidate = groups.get(key) || {key, provider:'qq', requiresConfirmation:true, artists, evidence:[]};
    if (!candidate.evidence.some(e => e.songId === song.mid)) candidate.evidence.push({songId:song.mid, title:name, album:song.album?.name || '', type:'search-match', versionDifference:false, releaseDate:song.time_public || '', url:`https://y.qq.com/n/ryqq/songDetail/${song.mid}`});
    groups.set(key, candidate);
  }
  const candidates = [...groups.values()];
  return {provider:'qq', candidates, status:candidates.length > 1 ? 'conflict' : candidates.length ? 'unique' : 'unresolved'};
}

export function createQqOriginalLookup({fetchImpl=fetch, now=Date.now} = {}) {
  const cache = new Map(), pending = new Map();
  let active = 0;
  return async (title, aliases=[]) => {
    const key = JSON.stringify([title, aliases]), cached = cache.get(key);
    if (cached?.until > now()) return cached.result;
    if (pending.has(key)) return pending.get(key);
    if (active >= 4) throw Object.assign(new Error('QQ 音乐查询繁忙，请稍后重试'), {status:429});
    active++;
    const task = (async () => {
      try {
        const module = 'music.search.SearchCgiService';
        const response = await fetchImpl('https://u.y.qq.com/cgi-bin/musicu.fcg', {
          method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
          headers:{'Content-Type':'application/json', Referer:'https://y.qq.com/'},
          body:JSON.stringify({[module]:{module, method:'DoSearchForQQMusicDesktop', param:{query:title, num_per_page:40, page_num:1, search_type:0}}})
        });
        if (!response.ok) throw new Error('Upstream HTTP error');
        const body = await response.json(), result = body[module];
        if (body.code !== 0 || result?.code !== 0 || !Array.isArray(result.data?.body?.song?.list)) throw new Error('Upstream response error');
        const candidates = qqCandidates(title, aliases, result.data.body.song.list);
        if (cache.size >= 500) cache.delete(cache.keys().next().value);
        cache.set(key, {result:candidates, until:now()+600000});
        return candidates;
      } catch {
        throw Object.assign(new Error('QQ 音乐查询失败，请稍后重试'), {status:502});
      } finally { active--; pending.delete(key); }
    })();
    pending.set(key, task);
    return task;
  };
}
