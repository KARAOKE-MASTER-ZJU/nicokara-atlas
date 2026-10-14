import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const origin = 'https://revuestarlight.com';
const clean = value => String(value || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&quot;/g, '"').trim();
const musicLinks = html => [...new Set([...String(html || '').matchAll(/https:\/\/revuestarlight\.com\/music\/[a-zA-Z0-9_/-]+/g)].map(match => match[0]))];

async function getJson(url, fetcher) {
  const response = await fetcher(url, {headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error(`官网 API 返回 HTTP ${response.status}：${url}`);
  return {data: await response.json(), totalPages: Number(response.headers.get('X-WP-TotalPages') || 1)};
}

export async function checkRevueOfficialUpdates({since, catalog, fetcher = fetch} = {}) {
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since))) throw new Error('需要 --since=YYYY-MM-DD');
  const {data: index} = await getJson(`${origin}/wp-json/`, fetcher);
  const routes = index.routes || {};
  const route = routes['/wp/v2/music'] ? 'music' : routes['/wp/v2/posts'] ? 'posts' : null;
  if (!route) throw new Error('官网 API 未公开 music 或 posts 目录');
  const known = new Set((catalog || []).map(song => song.title?.normalize('NFKC')).filter(Boolean));
  const updates = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const url = new URL(`${origin}/wp-json/wp/v2/${route}`);
    url.searchParams.set('after', `${since}T00:00:00`);
    url.searchParams.set('per_page', '100');
    url.searchParams.set('page', String(page));
    url.searchParams.set('_fields', 'id,date,link,title,content');
    const response = await getJson(url, fetcher);
    if (!Array.isArray(response.data)) throw new Error('官网 API 目录格式发生变化');
    pages = response.totalPages;
    if (pages > 20) throw new Error('官网 API 分页超过安全上限');
    for (const item of response.data) {
      const title = clean(item.title?.rendered);
      if (!title || !item.link) continue;
      const links = musicLinks(item.content?.rendered);
      const musicWords = /音楽|楽曲|CD|シングル|アルバム|music|配信/i;
      if (route === 'posts' && !links.length && !musicWords.test(title) && !musicWords.test(clean(item.content?.rendered))) continue;
      updates.push({title, date: item.date, url: item.link, musicLinks: links, exactTitleInManualCatalog: known.has(title.normalize('NFKC'))});
    }
  }
  return {checkedAt: new Date().toISOString(), since, source: `${origin}/wp-json/wp/v2/${route}`, updates, note: '仅列出官网新增音乐页面供人工核对；标题不等于曲目，不自动补入历史清单或曲库。'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = Object.fromEntries(process.argv.slice(2).filter(arg => arg.startsWith('--') && arg.includes('=')).map(arg => {const split = arg.indexOf('='); return [arg.slice(2, split), arg.slice(split + 1)];}));
  const catalog = JSON.parse(await readFile(resolve(args.catalog || 'data/revue-starlight-candidates.json'), 'utf8'));
  const out = resolve(args.out || 'outputs/revue-starlight/official-updates.json');
  try {
    const report = await checkRevueOfficialUpdates({since: args.since, catalog});
    await mkdir(resolve(out, '..'), {recursive: true});
    await writeFile(out, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({source: report.source, updates: report.updates.length, out}));
  } catch (error) {
    console.error(`官网增量检查失败：${error.message}`);
    process.exitCode = 1;
  }
}
