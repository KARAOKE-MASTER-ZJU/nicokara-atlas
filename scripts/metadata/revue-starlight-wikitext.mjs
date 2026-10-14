import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {basename, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const instrumental = /(?:\b(?:instrumental|off[ -]?vocal|karaoke)\b|インスト|伴奏)/i;
const instrumentalAlbum = /电视动画(?:<br\s*\/?\s*>)?OST|オリジナルサウンドトラック|剧中歌伴奏专辑|インストアルバム/i;
const section = /^={2,}\s*(.*?)\s*={2,}\s*$/;
const song = /^#\s*(?:\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|([^\n<]+))/;

const clean = value => value.replace(/<br\s*\/?\s*>/gi, ' ').replace(/{{lj\|([^{}|]+)}}/gi, '$1').replace(/{{[^{}]*}}/g, '').replace(/''+/g, '').replace(/\s+/g, ' ').trim();
const canonical = value => clean(value).normalize('NFKC').replace(/[！!]/g, '!').replace(/[～〜]/g, '〜');
const groups = new Map([
  ['Starlight九九组', 'スタァライト九九組'],
  ['芙洛提亚艺术学校', 'フロンティア芸術学校'],
  ['凛明馆女子学校', '凛明館女子学校'],
  ['席格菲尔特音乐学院中等部', 'シークフェルト音楽学院中等部'],
  ['青岚综合艺术院', '青嵐総合芸術院'],
]);

export function revueCatalogEntry(song) {
  const known = song.occurrences.map(item => groups.get(item.section[0])).find(Boolean);
  const section = song.occurrences[0]?.section[0];
  return {title: song.title, occurrences: song.occurrences.length, group: known || (section === '影像BD' ? '舞台・映像特典' : section === '手游相关' ? 'Re LIVE' : 'その他'), performerConfirmed: Boolean(known)};
}

export function parseRevueWikitext(text, sourceName = 'manual.wikitext') {
  let headings = [];
  let soundtrackRow = false;
  const entries = [], ignored = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (/^\|-/.test(line)) soundtrackRow = false;
    if (instrumentalAlbum.test(line)) soundtrackRow = true;
    const heading = line.match(section);
    if (heading) {
      const level = line.match(/^=+/)[0].length;
      headings = headings.slice(0, level - 2);
      headings[level - 2] = clean(heading[1]);
      continue;
    }
    const match = line.match(song);
    if (!match) continue;
    const title = canonical(match[2] || match[1] || match[3]);
    if (soundtrackRow) { ignored.push({source: sourceName, line: index + 1, value: title, reason: 'instrumental_album'}); continue; }
    if (!title || /^楽曲ストーリー(?:\s|$)/i.test(title)) { ignored.push({source: sourceName, line: index + 1, value: line.trim(), reason: 'not_a_song'}); continue; }
    if (instrumental.test(title)) { ignored.push({source: sourceName, line: index + 1, value: title, reason: 'instrumental'}); continue; }
    entries.push({title, source: sourceName, line: index + 1, section: headings.filter(Boolean)});
  }
  return {entries, ignored};
}

export function dedupeRevueEntries(parsed) {
  const byTitle = new Map();
  for (const entry of parsed.flatMap(value => value.entries)) {
    const id = canonical(entry.title);
    const result = byTitle.get(id) || {title: entry.title, occurrences: []};
    result.occurrences.push({...entry});
    byTitle.set(id, result);
  }
  return [...byTitle.values()].sort((a, b) => a.title.localeCompare(b.title, 'ja'));
}

export async function createRevueInventory({sources, out = 'outputs/revue-starlight', catalog, ostReview} = {}) {
  if (!Array.isArray(sources) || !sources.length) throw new Error('At least one --source file is required');
  const parsed = await Promise.all(sources.map(async (path, index) => parseRevueWikitext(await readFile(path, 'utf8'), `${index + 1}:${basename(path)}`)));
  const songs = dedupeRevueEntries(parsed);
  const ignored = parsed.flatMap(value => value.ignored);
  const report = {generatedAt: new Date().toISOString(), sources: sources.map(path => resolve(path)), uniqueSongs: songs.length, sourceEntries: parsed.reduce((total, value) => total + value.entries.length, 0), duplicatesRemoved: parsed.reduce((total, value) => total + value.entries.length, 0) - songs.length, ignored};
  out = resolve(out);
  await mkdir(out, {recursive: true});
  await writeFile(`${out}/inventory.json`, JSON.stringify({report, songs}, null, 2) + '\n');
  await writeFile(`${out}/INVENTORY.md`, ['# 少女歌剧手动曲目清单', '', `来源条目：${report.sourceEntries}`, `去重后曲目：${report.uniqueSongs}`, `重复条目：${report.duplicatesRemoved}`, `已忽略：${ignored.length}`, '', '## 曲目', '', ...songs.map((entry, index) => `${index + 1}. ${entry.title}（${entry.occurrences.length} 次：${entry.occurrences.map(value => `${value.source}:${value.line}`).join('；')}）`), '', '此清单来自维护者手动提供的 wikitext；仅用于本地审核，尚未写入应用曲库。'].join('\n'));
  await writeFile(`${out}/OST-REVIEW.md`, ['# OST / 伴奏待核对', '', '以下来自标注为原声带或伴奏专辑的行，暂不进入可唱曲目清单。', '', ...ignored.filter(item => item.reason === 'instrumental_album').map(item => `- ${item.value}（${item.source}:${item.line}）`), ''].join('\n'));
  if (catalog) await writeFile(resolve(catalog), JSON.stringify(songs.map(revueCatalogEntry), null, 2) + '\n');
  if (ostReview) {
    const ost = new Map();
    for (const item of ignored.filter(value => value.reason === 'instrumental_album')) {
      const title = canonical(item.value);
      ost.set(title, (ost.get(title) || 0) + 1);
    }
    const known = new Set(songs.map(song => song.title));
    await writeFile(resolve(ostReview), JSON.stringify([...ost].map(([title, occurrences]) => ({title, occurrences, alsoInCatalog: known.has(title)})).sort((a, b) => a.title.localeCompare(b.title, 'ja')), null, 2) + '\n');
  }
  return {report, songs};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const sources = args.filter(arg => arg.startsWith('--source=')).map(arg => arg.slice('--source='.length));
  const out = args.find(arg => arg.startsWith('--out='))?.slice('--out='.length);
  const catalog = args.find(arg => arg.startsWith('--catalog='))?.slice('--catalog='.length);
  const ostReview = args.find(arg => arg.startsWith('--ost-review='))?.slice('--ost-review='.length);
  const {report} = await createRevueInventory({sources, out, catalog, ostReview});
  console.log(JSON.stringify(report, null, 2));
}
