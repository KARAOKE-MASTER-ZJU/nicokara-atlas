import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateLibrary} from '../../server/library.mjs';

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const keyFor = value => createHash('sha256').update(value.normalize('NFKC')).digest('hex').slice(0, 12);
const comparableTitle = value => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export function buildRevueLibrary(catalog, enrichment, resourceData) {
  const tags = [
    {id: 'revue:project', name: '少女☆歌劇 レヴュースタァライト', scope: 'track', category: '企划'},
    {id: 'on', name: 'On Vocal', scope: 'video'},
    {id: 'off', name: 'Off Vocal', scope: 'video'},
    {id: 'vocal-unmarked', name: '未标注Vocal', scope: 'video'},
    {id: 'custom-time-anomaly', name: '时间异常', scope: 'video'},
  ];
  const groups = new Map(), performers = new Map(), resourceOwners = new Map(), tracks = [], versions = [], videos = [];
  const performerTag = name => {
    const normalized = name.trim().normalize('NFKC');
    if (!performers.has(normalized)) {
      const id = `performer-revue:${keyFor(normalized)}`;
      performers.set(normalized, id);
      tags.push({id, name: normalized, scope: 'songVersion', category: '歌手/乐队'});
    }
    return performers.get(normalized);
  };
  for (const song of catalog) {
    const key = keyFor(song.title), trackId = `revue:track:${key}`, versionId = `revue:version:${key}`;
    if (!groups.has(song.group)) {
      const id = `revue:group:${keyFor(song.group)}`;
      groups.set(song.group, id);
      tags.push({id, name: song.group, scope: 'track', category: song.performerConfirmed ? '系列与组合' : '来源分类'});
    }
    tracks.push({id: trackId, title: song.title, aliases: [], tagIds: ['revue:project', groups.get(song.group)]});
    const metadata = enrichment[song.title];
    const credits = !song.performerConfirmed && metadata?.status === 'confirmed' ? metadata.credits || [] : [];
    const singerIds = credits.length
      ? credits.flatMap(credit => [credit.character, credit.voiceActor].filter(Boolean).map(performerTag))
      : song.performerConfirmed ? [performerTag(song.group)] : [];
    versions.push({
      id: versionId, trackId,
      displayName: credits.length ? credits.map(credit => credit.character).join('、') : song.performerConfirmed ? song.group : '演唱者待核对',
      tagIds: [...new Set(singerIds)],
    });
    for (const resource of resourceData.songs[song.title]?.resources || []) {
      if (resourceOwners.has(resource.url))
        throw new Error(`重复视频资源：${resource.url}（${resourceOwners.get(resource.url)} / ${song.title}）`);
      const songKey = comparableTitle(song.title), sourceKey = comparableTitle(resource.sourceTitle || resource.title);
      const conflictingSong = catalog.find(candidate => {
        const candidateKey = comparableTitle(candidate.title);
        return candidateKey !== songKey && candidateKey.includes(songKey) && sourceKey.includes(candidateKey);
      });
      if (conflictingSong)
        throw new Error(`视频标题属于更具体的曲目：${song.title} → ${conflictingSong.title}（${resource.url}）`);
      resourceOwners.set(resource.url, song.title);
      videos.push({...resource, songVersionId: versionId});
    }
  }
  return validateLibrary({tags, tracks, versions, videos});
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const catalog = await readJson(resolve('data/revue-starlight-candidates.json'));
  const enrichment = await readJson(resolve('data/revue-starlight-enrichment.json'));
  const resources = await readJson(resolve('data/revue-starlight-resources.json'));
  const titles = new Set(catalog.map(song => song.title));
  const searched = Object.entries(resources.songs).filter(([title, entry]) => titles.has(title) && entry.searchedAt && Array.isArray(entry.resources));
  if (searched.length !== catalog.length || Object.keys(resources.songs).length !== catalog.length)
    throw new Error(`B 站搜索尚未完成：${searched.length}/${catalog.length} 首，不能生成正式导入数据`);
  const library = buildRevueLibrary(catalog, enrichment, resources);
  const path = resolve('data/revue-starlight-library.json');
  await writeFile(path, JSON.stringify(library, null, 2) + '\n');
  console.log(JSON.stringify({tracks: library.tracks.length, versions: library.versions.length, videos: library.videos.length, output: path}));
}
