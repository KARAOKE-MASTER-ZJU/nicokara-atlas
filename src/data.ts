import imported from './imported-data.json';
import type { Library, Tag } from './types';

const tag = (id: string, name: string, category: Tag['category'], scope: Tag['scope'], aliases: string[] = []): Tag => ({ id, name, category, scope, aliases, status: 'active' });
const baseTags: Tag[] = [
  tag('live','LIVE','video_version','video',['现场']),
  tag('on','On Vocal','vocal','video'), tag('off','Off Vocal','vocal','video'),
  tag('custom-time-anomaly','时间异常','video_length','video'),
];
const performerTags: Tag[] = imported.performerTags.map(t => tag(t.id,t.name,'performer','songVersion'));

export const initialLibrary: Library = {
  tags: [...baseTags,...performerTags],
  tracks: imported.tracks,
  versions: imported.versions,
  videos: imported.videos,
};
