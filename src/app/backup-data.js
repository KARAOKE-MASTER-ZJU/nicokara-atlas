// Pure backup validation; every check completes before any current data is replaced.
(function () {
  const clone = value => JSON.parse(JSON.stringify(value));
  const hasControlCharacters = value => [...value].some(char => char.charCodeAt(0) < 32);
  function validateLibrary(library) {
    if (!library || typeof library !== 'object') throw new Error('备份缺少曲库数据');
    const ids = {};
    for (const group of ['tags', 'tracks', 'versions', 'videos']) {
      if (!Array.isArray(library[group])) throw new Error(`备份缺少 ${group} 列表`);
      ids[group] = new Set();
      for (const item of library[group]) {
        if (!item || typeof item.id !== 'string' || !item.id || /[\s"'<>&]/u.test(item.id) || hasControlCharacters(item.id) || ids[group].has(item.id)) throw new Error(`${group} 包含无效或重复 ID`);
        ids[group].add(item.id);
        if (group !== 'tags' && (!Array.isArray(item.tagIds) || item.tagIds.some(id => typeof id !== 'string'))) throw new Error(`${group} 标签列表格式不正确`);
      }
    }
    for (const tag of library.tags) {
      if (typeof tag.name !== 'string' || !['track', 'songVersion', 'video', 'custom'].includes(tag.scope)) throw new Error('标签名称或作用层级不正确');
    }
    for (const track of library.tracks) {
      if (typeof track.title !== 'string' || !Array.isArray(track.aliases) || track.aliases.some(alias => typeof alias !== 'string')) throw new Error('歌曲名称或别名格式不正确');
      if (track.releaseDate !== undefined && !window.NicokaraSongRelease.validRelease(track.releaseDate)) throw new Error('歌曲发布时间或来源格式不正确');
    }
    for (const version of library.versions) {
      if (!ids.tracks.has(version.trackId) || typeof version.displayName !== 'string') throw new Error('演唱版本指向不存在的歌曲或名称无效');
    }
    for (const video of library.videos) {
      if (!ids.versions.has(video.songVersionId) || typeof video.title !== 'string' || typeof video.url !== 'string') throw new Error('视频信息无效或指向不存在的演唱版本');
      if (video.url) {
        if (/["'<>]/u.test(video.url) || hasControlCharacters(video.url)) throw new Error('视频链接包含无效字符');
        let parsed;
        try { parsed = new URL(video.url); } catch { throw new Error('视频链接格式不正确'); }
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('视频链接必须使用 HTTP 或 HTTPS');
      }
    }
    for (const group of ['tracks', 'versions', 'videos']) for (const item of library[group]) {
      if (item.tagIds.some(id => !ids.tags.has(id))) throw new Error(`${group} 引用了不存在的标签`);
    }
    return clone(library);
  }
  function parse(value) {
    if (!value || value.format !== 'nicokara-atlas-backup' || value.schemaVersion !== 1) throw new Error('不是受支持的 NICOKARA ATLAS 完整备份');
    const library = validateLibrary(value.library);
    // Keep stale favorite IDs too: a shared-library change can temporarily hide a previously saved song.
    if (!Array.isArray(value.favorites) || value.favorites.some(id => typeof id !== 'string' || !id)) throw new Error('收藏列表格式不正确');
    if (value.favoritesOwner != null && typeof value.favoritesOwner !== 'string') throw new Error('收藏用户格式不正确');
    if (![20, 50, 100, 500, 1000].includes(value.preferences?.pageSize)) throw new Error('分页设置格式不正确');
    return {...clone(value), library};
  }
  function create(library, favorites, preferences, favoritesOwner = null) {
    return parse({format: 'nicokara-atlas-backup', schemaVersion: 1, exportedAt: new Date().toISOString(), library, favorites, favoritesOwner, preferences});
  }
  window.NicokaraBackup = {validateLibrary, parse, create};
})();
