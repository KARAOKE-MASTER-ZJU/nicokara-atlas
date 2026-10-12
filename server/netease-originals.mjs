const normalize = title => String(title || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const specialVersion = title => /remix|re[ -]?arrange|instrumental|カラオケ|off.?vocal|\blive\b|\btour\b/i.test(title);

export function originalCandidates(title, aliases, songs) {
  const names = new Set([title, ...aliases].map(normalize).filter(Boolean));
  const matches = songs.filter(song => names.has(normalize(song.name)));
  const groups = new Map();
  for (const song of matches) {
    let original;
    if (song.originCoverType === 2 && song.originSongSimpleData?.artists?.length) {
      const linked = song.originSongSimpleData;
      original = {id: linked.songId, title: linked.name, artists: linked.artists, album: linked.albumMeta?.name || '', type: 'cover-link'};
    } else if (song.originCoverType === 1 && !specialVersion(song.name) && song.ar?.length) {
      original = {id: song.id, title: song.name, artists: song.ar, album: song.al?.name || '', type: 'original-label'};
    }
    if (!original || !original.id || !original.title) continue;
    const artists = original.artists.filter(artist => artist.id && artist.name).map(artist => ({id: String(artist.id), name: artist.name}));
    if (!artists.length || artists.length !== original.artists.length) continue;
    const key = artists.map(artist => artist.id).sort().join(',');
    const candidate = groups.get(key) || {key, artists, evidence: []};
    const evidence = {songId: String(original.id), title: original.title, album: original.album, type: original.type, viaSongId: String(song.id), viaArtists: (song.ar || []).map(artist => artist.name), versionDifference: !names.has(normalize(original.title)), url: `https://music.163.com/song?id=${original.id}`};
    if (!candidate.evidence.some(item => item.songId === evidence.songId && item.viaSongId === evidence.viaSongId && item.type === evidence.type)) candidate.evidence.push(evidence);
    groups.set(key, candidate);
  }
  const candidates = [...groups.values()].sort((a, b) => Number(b.evidence.some(e => e.type === 'cover-link')) - Number(a.evidence.some(e => e.type === 'cover-link')));
  return {candidates, status: candidates.length > 1 ? 'conflict' : candidates.length ? 'unique' : 'unresolved', exactMatches: matches.length};
}

export function createOriginalLookup({loadApi = () => import('@neteasecloudmusicapienhanced/api'), now = Date.now} = {}) {
  const cache = new Map(), pending = new Map();
  let active = 0;
  return async (title, aliases = []) => {
    const key = JSON.stringify([title, aliases]);
    const cached = cache.get(key);
    if (cached && cached.until > now()) return cached.result;
    if (pending.has(key)) return pending.get(key);
    if (active >= 4) throw Object.assign(new Error('原唱查询繁忙，请稍后重试'), {status: 429});
    active++;
    const task = (async () => {
      try {
        const module = await loadApi(), api = module.default || module;
        const call = async (name, params) => {
          const response = await api[name]({...params, timeout: 10000});
          if (response.body?.code !== 200) throw new Error('Upstream response failed');
          return response.body;
        };
        const search = await call('cloudsearch', {keywords: title, type: 1, limit: 30});
        const ids = (search.result?.songs || []).map(song => song.id).filter(Boolean);
        const details = ids.length ? await call('song_detail', {ids: ids.join(',')}) : {songs: []};
        const result = originalCandidates(title, aliases, details.songs || []);
        if (cache.size >= 500) cache.delete(cache.keys().next().value);
        cache.set(key, {result, until: now() + 600000});
        return result;
      } catch (error) {
        if (error.status) throw error;
        throw Object.assign(new Error('网易云查询失败，请稍后重试'), {status: 502});
      } finally { active--; pending.delete(key); }
    })();
    pending.set(key, task);
    return task;
  };
}
