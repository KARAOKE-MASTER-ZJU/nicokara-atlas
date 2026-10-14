import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {dedupeRevueEntries, parseRevueWikitext, revueCatalogEntry} from './revue-starlight-wikitext.mjs';

test('manual Revue Starlight wikitext keeps songs, skips instrumentals and retains evidence', () => {
  const input = ['== 学校 ==', '=== 单曲 ===', '#[[中文名|{{lj|曲名！}}]]', '#[[曲名!]]', '#[[曲名（Instrumental）]]', '#楽曲ストーリー vol.1 「Example」'].join('\n');
  const parsed = parseRevueWikitext(input, 'manual.txt');
  const songs = dedupeRevueEntries([parsed]);
  assert.equal(parsed.ignored.length, 2);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].title, '曲名!');
  assert.equal(songs[0].occurrences.length, 2);
  assert.deepEqual(songs[0].occurrences[0].section, ['学校', '单曲']);
  assert.equal(songs[0].occurrences[0].pageTitle, '中文名');
});

test('soundtrack rows stay out of the singable catalog even when linked', () => {
  const parsed = parseRevueWikitext('! 电视动画OST\n#星のおどり場\n#[[伴奏版]]\n|-\n! 剧中歌\n#[[星のダイアローグ]]');
  assert.deepEqual(parsed.entries.map(item => item.title), ['星のダイアローグ']);
  assert.equal(parsed.ignored[0].reason, 'instrumental_album');
  assert.equal(parsed.ignored[1].reason, 'instrumental_album');
});

test('unlinked track lines are excluded even when the album is otherwise vocal', () => {
  const parsed = parseRevueWikitext('! 剧中歌专辑\n#child stars\n#[[星のダイアローグ]]\n#楽曲ストーリー vol.1');
  assert.deepEqual(parsed.entries.map(item => item.title), ['星のダイアローグ']);
  assert.deepEqual(parsed.ignored.map(item => item.reason), ['unlinked', 'not_a_song']);
});

test('school releases receive a group while stage CDs keep performer unconfirmed', () => {
  const school = revueCatalogEntry({title: 'BLUE ANTHEM', occurrences: [{section: ['青岚综合艺术院', '单曲']}]});
  const stage = revueCatalogEntry({title: '舞台曲', occurrences: [{section: ['影像BD', '舞台BD及特典CD']}]});
  assert.equal(school.group, '青嵐総合芸術院');
  assert.equal(school.performerConfirmed, true);
  assert.equal(stage.group, '舞台・映像特典');
  assert.equal(stage.performerConfirmed, false);
});
