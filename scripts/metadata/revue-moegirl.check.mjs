import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {collectPendingRevueMetadata, extractSongMetadata, parseCharacterDirectory} from './revue-moegirl.mjs';

const groups = `-- 西克菲尔特音乐学院中等部
["A"] = {"A", "甲"},
-- 圣翔音乐学园
["B"] = {"B", "乙"},`;
const characters = `ci["$A"] = {
["日文姓名"] = "角色甲",
["声优日文姓名"] = "声优甲",
}
ci["$B"] = {
["日文姓名"] = "角色乙",
["声优日文姓名"] = "声优乙",
}`;
const song = `{{Infobox Song
|歌曲名=例曲
|演唱='''合唱'''
{{少女歌剧/角色表述|甲}}
{{少女歌剧/角色表述|乙}}
|作词=三浦香
|作曲=坂部剛
|时长=2:52
}}`;

test('song infobox keeps both fictional characters and voice actors', () => {
  const metadata = extractSongMetadata(song, parseCharacterDirectory(groups, characters), '例曲');
  assert.equal(metadata.status, 'confirmed');
  assert.deepEqual(metadata.credits.map(({character, voiceActor}) => [character, voiceActor]), [['角色甲', '声优甲'], ['角色乙', '声优乙']]);
  assert.deepEqual(metadata.groups, ['シークフェルト音楽学院中等部', '聖翔音楽学園']);
  assert.equal(metadata.durationSeconds, 172);
});

test('group alias 99gumi does not leave a full cast in review', () => {
  const text = song.replace('{{少女歌剧/角色表述|乙}}', '{{少女歌剧/角色表述|99gumi}}');
  const metadata = extractSongMetadata(text, parseCharacterDirectory(groups, characters), '例曲');
  assert.equal(metadata.status, 'confirmed');
  assert.deepEqual(metadata.groups, ['シークフェルト音楽学院中等部', 'スタァライト九九組']);
});

test('collection requests only songs whose performer needs review', async () => {
  const requested = [];
  const fetchImpl = async url => {
    const titles = new URL(url).searchParams.get('titles').split('|');
    requested.push(...titles);
    const pages = Object.fromEntries(titles.map((title, index) => [index, {title, revisions: [{slots: {main: {'*': title === 'Module:少女歌剧/NGroup' ? groups : title === 'Module:少女歌剧/Data/角色信息' ? characters : song}}}]}]));
    return {ok: true, json: async () => ({query: {pages}})};
  };
  const inventory = {songs: [
    {title: '待核对', occurrences: [{pageTitle: '例曲'}]},
    {title: '已有演唱者', occurrences: [{pageTitle: '无需请求'}]},
  ]};
  const catalog = [{title: '待核对', performerConfirmed: false}, {title: '已有演唱者', performerConfirmed: true}];
  const result = await collectPendingRevueMetadata({inventory, catalog, fetchImpl});
  assert.equal(result.records['待核对'].status, 'confirmed');
  assert.equal(result.records['已有演唱者'], undefined);
  assert.ok(requested.includes('例曲'));
  assert.ok(!requested.includes('无需请求'));
});

test('checked-in enrichment includes Fantasista role and actor pairs', async () => {
  const records = JSON.parse(await readFile(new URL('../../data/revue-starlight-enrichment.json', import.meta.url)));
  const fantasista = records['ファンタジスタ'];
  assert.equal(fantasista.status, 'confirmed');
  assert.ok(fantasista.credits.some(({character, voiceActor}) => character === '西條クロディーヌ' && voiceActor === '相羽あいな'));
  assert.equal(fantasista.credits.length, 10);
  assert.equal(records['3·7·5·1·0'].status, 'confirmed');
});
