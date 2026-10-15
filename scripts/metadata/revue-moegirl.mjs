import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const api = process.env.REVUE_MOEGIRL_API || 'https://moegirl.icu/api.php';
const source = process.env.REVUE_MOEGIRL_SOURCE || 'https://moegirl.icu/';
const schools = new Map([
  ['圣翔音乐学园', '聖翔音楽学園'],
  ['凛明馆女子学校', '凛明館女学校'],
  ['弗隆提亚艺术学校', 'フロンティア芸術学校'],
  ['西克菲尔特音乐学院', 'シークフェルト音楽学院'],
  ['西克菲尔特音乐学院中等部', 'シークフェルト音楽学院中等部'],
  ['青岚综合艺术院', '青嵐総合芸術院'],
]);
const schoolHeadings = [...schools.keys()].sort((a, b) => b.length - a.length);
const groupNames = new Map([...schools, ['Starlight九九组', 'スタァライト九九組'], ['99gumi', 'スタァライト九九組']]);

function apiUrl(parameters) {
  const url = new URL(api);
  for (const [key, value] of Object.entries({format: 'json', ...parameters})) url.searchParams.set(key, value);
  return url;
}

async function query(parameters, fetchImpl = fetch) {
  const response = await fetchImpl(apiUrl(parameters), {headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`Moegirl mirror returned ${response.status}`);
  const json = await response.json();
  if (json.error) throw new Error(json.error.info || json.error.code);
  return json.query;
}

function revision(page) { return page?.revisions?.[0]?.slots?.main?.['*'] || ''; }

function firstTemplate(text, name) {
  const start = text.search(new RegExp(`\\{\\{\\s*${name}\\b`, 'i'));
  if (start < 0) return '';
  let depth = 0;
  for (let index = start; index < text.length - 1; index++) {
    if (text.slice(index, index + 2) === '{{') { depth++; index++; }
    else if (text.slice(index, index + 2) === '}}') {
      depth--; index++;
      if (!depth) return text.slice(start + 2, index - 1);
    }
  }
  return '';
}

export function songInfoboxFields(text) {
  const template = firstTemplate(text, 'Infobox Song');
  if (!template) return null;
  const parts = [];
  let current = '', braces = 0, links = 0;
  for (let index = 0; index < template.length; index++) {
    const pair = template.slice(index, index + 2);
    if (pair === '{{') { braces++; current += pair; index++; continue; }
    if (pair === '}}') { braces--; current += pair; index++; continue; }
    if (pair === '[[') { links++; current += pair; index++; continue; }
    if (pair === ']]') { links--; current += pair; index++; continue; }
    if (template[index] === '|' && braces === 0 && links === 0) { parts.push(current); current = ''; continue; }
    current += template[index];
  }
  parts.push(current);
  const fields = new Map();
  for (const part of parts.slice(1)) {
    const equal = part.indexOf('=');
    if (equal > 0) fields.set(part.slice(0, equal).trim(), part.slice(equal + 1).trim());
  }
  return fields;
}

function plain(value = '') {
  while (/\{\{lj\|([^{}]*)\}\}/i.test(value)) value = value.replace(/\{\{lj\|([^{}]*)\}\}/gi, '$1');
  return value.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/<br\s*\/?\s*>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '').replace(/''+/g, '').replace(/\s+/g, ' ').trim();
}

export function parseCharacterDirectory(groupsText, dataText) {
  const aliases = new Map(), schoolByKey = new Map(), details = new Map();
  const headings = [...groupsText.matchAll(/^\s*--\s*(.+)$/gm)].map(match => ({index: match.index, title: match[1].trim()}));
  for (const row of groupsText.matchAll(/\["([^"]+)"\]\s*=\s*\{([^{}]*)\}/g)) {
    const key = row[1];
    for (const alias of [key, ...[...row[2].matchAll(/"([^"]+)"/g)].map(match => match[1])]) aliases.set(alias.toLowerCase(), key);
    const heading = headings.findLast(item => item.index < row.index)?.title || '';
    const school = schools.get(schoolHeadings.find(name => heading.startsWith(name)));
    if (school) schoolByKey.set(key, school);
  }
  for (const [, key, body] of dataText.matchAll(/ci\["\$([^"]+)"\]\s*=\s*\{([\s\S]*?)\n\}/g)) {
    const field = name => body.match(new RegExp(`\\["${name}"\\]\\s*=\\s*"([^"]+)"`))?.[1] || '';
    const character = field('日文姓名') || field('姓名');
    const voiceActor = field('声优日文姓名') || field('声优姓名');
    if (character) details.set(key, {character, voiceActor, school: schoolByKey.get(key) || ''});
    aliases.set(key.toLowerCase(), key);
    if (character) aliases.set(character.toLowerCase(), key);
  }
  return {aliases, details};
}

export function extractSongMetadata(text, directory, pageTitle) {
  const fields = songInfoboxFields(text);
  if (!fields) return {pageTitle, status: 'no_infobox'};
  const singer = fields.get('演唱') || '';
  const aliases = [...singer.matchAll(/\{\{少女歌剧\/角色表述\|([^|}]+)/g)].map(match => match[1].trim());
  const credits = [], unknownAliases = [];
  const groups = new Set();
  for (const alias of aliases) {
    const key = directory.aliases.get(alias.toLowerCase());
    if (groupNames.has(key) || groupNames.has(alias.toLowerCase())) { groups.add(groupNames.get(key) || groupNames.get(alias.toLowerCase())); continue; }
    const detail = directory.details.get(key);
    if (!detail) { unknownAliases.push(alias); continue; }
    if (detail.voiceActor && !credits.some(item => item.character === detail.character)) credits.push(detail);
    else if (!detail.voiceActor) unknownAliases.push(alias);
    if (detail.school) groups.add(detail.school);
  }
  const duration = fields.get('时长')?.match(/\b(\d{1,2}):(\d{2})\b/);
  const ensemble = singer.match(/'''([^{}'<]+)'''/)?.[1]?.trim() || '';
  const status = credits.length && !unknownAliases.length ? 'confirmed' : 'needs_review';
  const parsedTitle = plain(fields.get('歌曲名'));
  return {
    pageTitle, sourceUrl: source + encodeURIComponent(pageTitle.replaceAll(' ', '_')),
    status, title: parsedTitle.includes('{{') ? pageTitle : parsedTitle, ensemble,
    groups: [...groups], credits, unknownAliases,
    lyricist: plain(fields.get('作词')), composer: plain(fields.get('作曲')), arranger: plain(fields.get('编曲')),
    durationSeconds: duration ? Number(duration[1]) * 60 + Number(duration[2]) : null,
  };
}

export async function collectPendingRevueMetadata({inventory, catalog, fetchImpl = fetch} = {}) {
  const pending = new Map(catalog.filter(song => !song.performerConfirmed).map(song => [song.title, song]));
  const tasks = inventory.songs.filter(song => pending.has(song.title)).map(song => ({
    title: song.title,
    pageTitle: song.occurrences.map(item => item.pageTitle).find(title => title && !title.includes('#')) || song.occurrences[0]?.pageTitle,
  }));
  const moduleTitles = ['Module:少女歌剧/NGroup', 'Module:少女歌剧/Data/角色信息'];
  const moduleQuery = await query({action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: moduleTitles.join('|')}, fetchImpl);
  const modulePages = new Map(Object.values(moduleQuery.pages).map(page => [page.title, revision(page)]));
  const directory = parseCharacterDirectory(modulePages.get(moduleTitles[0]) || '', modulePages.get(moduleTitles[1]) || '');
  if (!directory.details.size) throw new Error('Moegirl character directory unavailable');
  const pages = new Map();
  const titles = [...new Set(tasks.map(task => task.pageTitle?.split('#')[0]).filter(Boolean))];
  for (let index = 0; index < titles.length; index += 20) {
    const batch = titles.slice(index, index + 20);
    const result = await query({action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', redirects: '1', titles: batch.join('|')}, fetchImpl);
    const renamed = new Map([...(result.normalized || []), ...(result.redirects || [])].map(item => [item.from, item.to]));
    const found = new Map(Object.values(result.pages).map(page => [page.title, revision(page)]));
    for (const title of batch) pages.set(title, found.get(renamed.get(renamed.get(title) || title) || renamed.get(title) || title) || '');
  }
  const records = {};
  for (const task of tasks) {
    if (!task.pageTitle) { records[task.title] = {status: 'no_page_title'}; continue; }
    records[task.title] = extractSongMetadata(pages.get(task.pageTitle.split('#')[0]) || '', directory, task.pageTitle.split('#')[0]);
  }
  return {records, report: {pending: tasks.length, confirmed: Object.values(records).filter(item => item.status === 'confirmed').length, needsReview: Object.values(records).filter(item => item.status !== 'confirmed').length}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const inventory = JSON.parse(await readFile(resolve('outputs/revue-starlight/inventory.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(resolve('data/revue-starlight-candidates.json'), 'utf8'));
  const result = await collectPendingRevueMetadata({inventory, catalog});
  await writeFile(resolve('data/revue-starlight-enrichment.json'), JSON.stringify(result.records, null, 2) + '\n');
  console.log(JSON.stringify(result.report));
}
