import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import worker, {configureSearchPolicy, configureSearchStorage} from '../../worker/index.js';
import {inferSiblingVocalTags, inferVideoTags, screenVideoDurations} from '../tag-rules.mjs';

const catalogPath = resolve('data/revue-starlight-candidates.json');
const enrichmentPath = resolve('data/revue-starlight-enrichment.json');
const outputPath = resolve('data/revue-starlight-resources.json');
const checkpointPath = resolve('outputs/revue-starlight-search-checkpoints.json');
const policyPath = resolve('outputs/revue-starlight-search-policy.json');
const projectName = /少女[☆★]?歌[劇剧]|レヴュースタァライト|revue\s*starlight|スタァライト|九九[組组]|シークフェルト|青嵐|凛明館|フロンティア芸術|スタリラ/iu;
const comparableTitle = value => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const keyFor = title => createHash('sha256').update(title.normalize('NFKC')).digest('hex').slice(0, 12);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function belongsToRevue(item, metadata) {
  const text = [item.title, item.tag, item.description, ...(item.parts || []).map(part => part.part)].filter(Boolean).join(' ');
  if (projectName.test(text)) return true;
  const credits = metadata?.credits || [];
  if (credits.some(credit => credit.character && text.includes(credit.character))) return true;
  const actors = new Set(credits.map(credit => credit.voiceActor).filter(name => name && text.includes(name)));
  return actors.size >= 2;
}

export function savedResources(song, items, metadata, catalog = []) {
  const key = keyFor(song.title), seen = new Set(), resources = [];
  const songKey = comparableTitle(song.title);
  const longerTitles = catalog.map(entry => comparableTitle(entry.title || entry))
    .filter(title => title !== songKey && title.includes(songKey));
  for (const item of items) {
    if (!/^BV[0-9A-Za-z]{10}$/.test(item.bvid || '') || !belongsToRevue(item, metadata)) continue;
    if (longerTitles.some(title => comparableTitle(item.title).includes(title))) continue;
    const parts = item.parts?.length ? item.parts : [{page: 1, part: '', duration: item.duration}];
    for (const part of parts) {
      const page = Number(part.page) || 1;
      const url = `https://www.bilibili.com/video/${item.bvid}/?p=${page}`;
      if (seen.has(url)) continue;
      seen.add(url);
      resources.push({
        id: `revue:video:${key}:${item.bvid}:p${page}`,
        songVersionId: `revue:version:${key}`,
        title: part.part && part.part !== item.title ? `${item.title} / ${part.part}` : item.title,
        sourceTitle: item.title, sourcePartTitle: part.part || '',
        sourceTags: String(item.tag || '').split(/[,，;]/u).map(tag => tag.trim()).filter(Boolean),
        url, platform: 'Bilibili', duration: part.duration || item.duration || '',
        uploader: item.author || '', uploaderId: item.uploaderId || null,
        tagIds: [], priority: Number(item.videoWeight) || 0,
      });
    }
  }
  return resources;
}

export function normalizeExistingResource(resource) {
  const split = resource.title.lastIndexOf(' / ');
  return {
    ...resource,
    sourceTitle: resource.sourceTitle || (split < 0 ? resource.title : resource.title.slice(0, split)),
    sourcePartTitle: resource.sourcePartTitle || (split < 0 ? '' : resource.title.slice(split + 3)),
    sourceTags: (resource.sourceTags || []).flatMap(tag => String(tag).split(/[,，;]/u).map(value => value.trim()).filter(Boolean)),
  };
}

async function save(data) {
  const temporary = `${outputPath}.tmp`;
  await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
  await rename(temporary, outputPath);
}

export function applyExistingVideoTags(data) {
  const resources = [];
  for (const [title, entry] of Object.entries(data.songs || {})) {
    for (const resource of entry.resources || []) {
      resource.tagIds = inferVideoTags(resource.sourceTitle || resource.title, resource.sourcePartTitle || '', resource.url, [title]);
      resources.push(resource);
    }
  }
  inferSiblingVocalTags(resources);
  for (const resource of resources)
    if (!resource.tagIds.some(id => id === 'on' || id === 'off')) resource.tagIds.push('vocal-unmarked');
  screenVideoDurations(resources);
  return data;
}

export function revueSearchOrder(catalog) {
  return [
    ...catalog.filter(song => song.group === 'スタァライト九九組'),
    ...catalog.filter(song => song.group !== 'スタァライト九九組'),
  ];
}

async function configureDiskCheckpoints() {
  await mkdir(resolve('outputs'), {recursive: true});
  const entries = await readJson(checkpointPath).catch(error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
  let writeTail = Promise.resolve();
  const persist = () => {
    const next = writeTail.then(async () => {
      await writeFile(`${checkpointPath}.tmp`, JSON.stringify(entries));
      await rename(`${checkpointPath}.tmp`, checkpointPath);
    });
    writeTail = next.catch(() => {});
    return next;
  };
  configureSearchStorage({
    async get(key) { return entries[key]; },
    async put(key, value) { entries[key] = value; await persist(); },
    async delete(key) { delete entries[key]; await persist(); },
  });
  const policy = await readJson(policyPath).catch(error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
  configureSearchPolicy({state: policy, save: async state => {
    await writeFile(`${policyPath}.tmp`, JSON.stringify(state));
    await rename(`${policyPath}.tmp`, policyPath);
  }});
}

export async function collectRevueResources({search} = {}) {
  const catalog = await readJson(catalogPath), enrichment = await readJson(enrichmentPath);
  const previous = await readJson(outputPath).catch(error => {
    if (error.code === 'ENOENT') return {source: 'bilibili-search', songs: {}};
    throw error;
  });
  const titles = new Set(catalog.map(song => song.title));
  const data = {source: 'bilibili-search', songs: Object.fromEntries(Object.entries(previous.songs)
    .filter(([title]) => titles.has(title))
    .map(([title, entry]) => [title, {...entry, resources: entry.resources
      .map(normalizeExistingResource)}]))};
  applyExistingVideoTags(data);
  await save(data);
  const forceTitles = new Set((process.env.REVUE_RESCAN_TITLES || '').split(',').map(title => title.trim()).filter(Boolean));
  const fetchSearch = search || (async title => {
    const url = new URL('http://localhost/api/bilibili-search');
    url.searchParams.set('keyword', title);
    const pending = [];
    const response = await worker.fetch(new Request(url, {signal: AbortSignal.timeout(120000)}), {}, {waitUntil(promise) { pending.push(promise); }});
    const body = await response.json();
    await Promise.allSettled(pending);
    if (!response.ok || !body.success) throw Object.assign(new Error(body.message || `Search HTTP ${response.status}`), {searchRejected: !!body.searchRejected});
    return body.items || [];
  });
  for (const song of revueSearchOrder(catalog)) {
    if (data.songs[song.title] && !forceTitles.has(song.title) && !(song.group === 'スタァライト九九組' && data.songs[song.title].resources.length === 0)) continue;
    let items;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        items = await fetchSearch(song.title);
        break;
      } catch (error) {
        if (!error.searchRejected || attempt === 3) throw error;
        const delay = (attempt + 1) * 10 * 60 * 1000;
        console.warn(JSON.stringify({title: song.title, reason: error.message, retryInMinutes: delay / 60000, searched: Object.keys(data.songs).length}));
        await pause(delay);
      }
    }
    const resources = savedResources(song, items, enrichment[song.title], catalog);
    data.songs[song.title] = {searchedAt: new Date().toISOString(), resources};
    applyExistingVideoTags(data);
    await save(data);
    console.log(JSON.stringify({done: Object.keys(data.songs).length, total: catalog.length, title: song.title, found: items.length, saved: resources.length}));
  }
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  globalThis.caches = {default: {match: async () => null, put: async () => {}}};
  await configureDiskCheckpoints();
  const data = await collectRevueResources();
  console.log(JSON.stringify({complete: Object.keys(data.songs).length, resources: Object.values(data.songs).reduce((total, song) => total + song.resources.length, 0)}));
}
