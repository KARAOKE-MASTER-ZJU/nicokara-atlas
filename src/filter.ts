import type { Library, TagScope, TrackMatch } from './types';

export const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s·・—_/()（）「」『』,，.。-]/g, '');
const containsAll = (ids: string[], required: string[]) => required.every(id => ids.includes(id));

export function filterLibrary(library: Library, query: string, selectedTagIds: string[]): TrackMatch[] {
  const versionsByTrack = new Map<string, typeof library.versions>();
  const videosByVersion = new Map<string, typeof library.videos>();
  for (const version of library.versions) versionsByTrack.set(version.trackId, [...(versionsByTrack.get(version.trackId) || []), version]);
  for (const video of library.videos) if (video.available) videosByVersion.set(video.songVersionId, [...(videosByVersion.get(video.songVersionId) || []), video]);
  const byScope = (scope: TagScope) => selectedTagIds.filter(id => library.tags.find(t => t.id === id)?.scope === scope);
  const trackTags = byScope('track'); const versionTags = byScope('songVersion'); const videoTags = byScope('video');
  const q = normalize(query);
  return library.tracks.flatMap(track => {
    if (!containsAll(track.tagIds, trackTags)) return [];
    const trackText = [track.id, ...(track.additionalIds || []), track.title, ...track.aliases, ...track.tagIds.flatMap(id => { const t = library.tags.find(x => x.id === id); return t ? [t.name, ...t.aliases] : []; })].join(' ');
    const versions = (versionsByTrack.get(track.id) || []).filter(v => containsAll(v.tagIds, versionTags)).flatMap(version => {
      const versionText = [version.displayName, ...version.tagIds.flatMap(id => { const t = library.tags.find(x => x.id === id); return t ? [t.name, ...t.aliases] : []; })].join(' ');
      const allVideos = [...(videosByVersion.get(version.id) || [])].sort((a, b) => b.priority - a.priority);
      const videos = videoTags.length ? allVideos.filter(video => containsAll(video.tagIds, videoTags)) : allVideos;
      if (videoTags.length && videos.length === 0) return [];
      const videoText = allVideos.flatMap(video => video.tagIds.flatMap(id => { const t = library.tags.find(x => x.id === id); return t ? [t.name, ...t.aliases] : []; })).join(' ');
      if (q && !normalize(`${trackText} ${versionText} ${videoText}`).includes(q)) return [];
      return [{ version, videos }];
    });
    return versions.length ? [{ track, versions }] : [];
  });
}

export function getTagCounts(library: Library, query: string, selectedTagIds: string[]) {
  return Object.fromEntries(library.tags.map(tag => {
    const withoutSelf = selectedTagIds.filter(id => id !== tag.id);
    const matches = filterLibrary(library, query, [...withoutSelf, tag.id]);
    return [tag.id, matches.reduce((sum, match) => sum + match.versions.length, 0)];
  }));
}
