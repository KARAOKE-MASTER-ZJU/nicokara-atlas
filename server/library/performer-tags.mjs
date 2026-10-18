import {randomUUID} from 'node:crypto';

/** @param {import('../../src/types.js').Library} data */
export function enforcePerformerTags(data) {
  const placeholders = new Set(['performer-unadded', ...data.tags.filter(tag =>
    ['performer', '歌手/乐队'].includes(tag.category || '') && ['未添加', '未标注', '未知'].includes(tag.name)
  ).map(tag => tag.id)]);
  /** @param {string} value */
  const key = value => String(value || '').normalize('NFKC').trim().toLowerCase();
  /** @param {import('../../src/types.js').Tag} tag */
  const isPerformer = tag => tag.id.startsWith('performer-') || ['performer', '歌手/乐队'].includes(tag.category || '');
  const performerIds = new Set(data.tags.filter(isPerformer).map(tag => tag.id));
  const activeIds = new Set(data.tags.filter(tag => isPerformer(tag) && !tag.mergedInto).map(tag => tag.id));
  /** @type {Map<string, import('../../src/types.js').Tag>} */
  const byName = new Map();
  for (const tag of data.tags) {
    if (activeIds.has(tag.id) && !placeholders.has(tag.id) && !byName.has(key(tag.name))) byName.set(key(tag.name), tag);
  }
  /** @type {Map<string, boolean>} */
  const creditedTracks = new Map();
  for (const version of data.versions) {
    const names = [...new Set(String(version.displayName || '').split('、').map(name => name.trim())
      .filter(name => name && !['未添加', '未标注', '未知', '待确认演唱者'].includes(name)))];
    if (names.length) {
      const actual = (version.tagIds || []).filter(id => !placeholders.has(id) && activeIds.has(id));
      const ids = actual.length ? actual : names.map(name => {
        let tag = byName.get(key(name));
        if (!tag) {
          tag = {id:'performer-local-' + randomUUID(), name, category:'performer', scope:'songVersion', tagIds:[]};
          data.tags.push(tag);
          byName.set(key(name), tag);
          performerIds.add(tag.id);
          activeIds.add(tag.id);
        }
        return tag.id;
      });
      version.tagIds = [...new Set([...(version.tagIds || []).filter(id => !placeholders.has(id)), ...ids])];
    }
    const credited = (version.tagIds || []).some(id => !placeholders.has(id) && performerIds.has(id));
    creditedTracks.set(version.trackId, creditedTracks.get(version.trackId) !== false && credited);
  }
  for (const track of data.tracks) {
    if (creditedTracks.get(track.id)) track.tagIds = (track.tagIds || []).filter(id => !placeholders.has(id));
  }
}
