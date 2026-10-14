import assert from 'node:assert/strict';
import test from 'node:test';
import {applyExistingVideoTags, normalizeExistingResource, revueSearchOrder, savedResources} from './revue-resources.mjs';
import {buildRevueLibrary} from './revue-library.mjs';

test('same-title videos from another project are not saved', () => {
  const song = {title: 'Fancy You'};
  const items = [
    {bvid: 'BV1QYWgeeE64', title: '【卡拉OK】Fancy You 少女☆歌劇 スタァライト九九組', tag: '少女歌剧,卡拉OK', parts: [{page: 1, part: 'On Vocal', duration: '4:00'}]},
    {bvid: 'BV1hYWgeeEDj', title: '【ニコカラ】Fancy You TWICE', parts: [{page: 1, part: 'Off Vocal', duration: '4:00'}]},
  ];
  const resources = savedResources(song, items);
  assert.equal(resources.length, 1);
  assert.match(resources[0].url, /BV1QYWgeeE64/);
  assert.equal(resources[0].sourcePartTitle, 'On Vocal');
  assert.deepEqual(resources[0].sourceTags, ['少女歌剧', '卡拉OK']);
});

test('search order puts Starlight Kukugumi first without changing either group order', () => {
  const catalog = [
    {title: 'Other A', group: '青嵐総合芸術院'},
    {title: 'Kukugumi A', group: 'スタァライト九九組'},
    {title: 'Other B', group: 'シークフェルト音楽学院中等部'},
    {title: 'Kukugumi B', group: 'スタァライト九九組'},
  ];
  assert.deepEqual(revueSearchOrder(catalog).map(song => song.title), [
    'Kukugumi A', 'Kukugumi B', 'Other A', 'Other B',
  ]);
  assert.deepEqual(catalog.map(song => song.title), ['Other A', 'Kukugumi A', 'Other B', 'Kukugumi B']);
});

test('one voice actor in unrelated content is not project evidence', () => {
  const metadata = {credits: [{character: '香子', voiceActor: '大橋彩香'}, {character: '双葉', voiceActor: '生田輝'}]};
  const unrelated = {bvid: 'BV1YH73zUEZF', title: 'アニソンカラオケランキングTOP5 女性声優 大橋彩香'};
  const creditedDuet = {bvid: 'BV1QYWgeeE64', title: 'TOP カラオケ 大橋彩香 生田輝'};
  assert.equal(savedResources({title: 'TOP'}, [unrelated], metadata).length, 0);
  assert.equal(savedResources({title: 'TOP'}, [creditedDuet], metadata).length, 1);
});

test('ver. variants from Bilibili search are retained as resources', () => {
  const item = {bvid: 'BV1QYWgeeE64', title: 'Fly Me to the Star 少女歌剧 ニコカラ', parts: [
    {page: 1, part: 'Fly Me to the Star 2nd ver.'},
    {page: 2, part: 'Fly Me to the Star'},
  ]};
  const resources = savedResources({title: 'Fly Me to the Star'}, [item]);
  assert.equal(resources.length, 2);
  assert.match(resources[0].url, /p=1/);
  assert.match(resources[1].url, /p=2/);
});

test('short song titles do not claim videos for another catalog song', () => {
  const items = [{bvid: 'BV1QYWgeeE64', title: '【カラオケ】RE:CREATE 少女歌剧'}];
  const catalog = [{title: 'RE:'}, {title: 'RE:CREATE'}];
  assert.equal(savedResources(catalog[0], items, null, catalog).length, 0);
  assert.equal(savedResources(catalog[1], items, null, catalog).length, 1);
  const finale = [{bvid: 'BV15dizYvEnp', title: '少女歌剧 Star Divine フィナーレ カラオケ'}];
  const starCatalog = [{title: 'Star Divine'}, {title: '-Star Divine- フィナーレ'}];
  assert.equal(savedResources(starCatalog[0], finale, null, starCatalog).length, 0);
  assert.equal(savedResources(starCatalog[1], finale, null, starCatalog).length, 1);
});

test('older saved resources gain separate source and part metadata', () => {
  const resource = normalizeExistingResource({title: '少女歌剧 ニコカラ / off vocal', sourceTags: ['少女歌剧,ニコカラ']});
  assert.equal(resource.sourceTitle, '少女歌剧 ニコカラ');
  assert.equal(resource.sourcePartTitle, 'off vocal');
  assert.deepEqual(resource.sourceTags, ['少女歌剧', 'ニコカラ']);
});

test('saved resources reuse the existing vocal tags', () => {
  const data = {songs: {Song: {resources: [
    {title: 'Song / on vocal', sourceTitle: 'Song', sourcePartTitle: 'on vocal', url: 'https://www.bilibili.com/video/BV1QYWgeeE64/?p=1', duration: '4:00', tagIds: []},
    {title: 'Song / instrumental', sourceTitle: 'Song', sourcePartTitle: 'instrumental', url: 'https://www.bilibili.com/video/BV1QYWgeeE64/?p=2', duration: '4:00', tagIds: []},
    {title: 'Song カラオケ', sourceTitle: 'Song カラオケ', sourcePartTitle: '', url: 'https://www.bilibili.com/video/BV1QYWgeeE65/?p=1', duration: '4:00', tagIds: []},
  ]}}};
  applyExistingVideoTags(data);
  assert.deepEqual(data.songs.Song.resources.map(resource => resource.tagIds), [['on'], ['off'], ['vocal-unmarked']]);
  assert.ok(data.songs.Song.resources.every(resource => resource.durationScreened));
});

test('formal library keeps songs separate and reuses singer tags', () => {
  const songs = [
    {title: 'Fancy You', group: 'スタァライト九九組', performerConfirmed: true},
    {title: 'Fantasista', group: '舞台・映像特典', performerConfirmed: false},
  ];
  const enrichment = {Fantasista: {status: 'confirmed', credits: [
    {character: '西條クロディーヌ', voiceActor: '相羽あいな'},
    {character: '雪代晶', voiceActor: '野本ほたる'},
  ]}};
  const resource = savedResources(songs[0], [{bvid: 'BV1QYWgeeE64', title: 'Fancy You 少女歌剧 カラオケ'}])[0];
  const library = buildRevueLibrary(songs, enrichment, {songs: {'Fancy You': {resources: [resource]}}});
  assert.equal(library.tracks.length, 2);
  assert.equal(library.versions.length, 2);
  assert.equal(library.videos.length, 1);
  assert.equal(library.videos[0].songVersionId, library.versions[0].id);
  assert.equal(library.versions[1].tagIds.length, 4);
  assert.equal(library.tags.filter(tag => tag.name === 'スタァライト九九組' && tag.category === '歌手/乐队').length, 1);
});

test('formal library rejects videos assigned to two songs', () => {
  const songs = [
    {title: 'Song A', group: 'スタァライト九九組', performerConfirmed: true},
    {title: 'Song B', group: 'スタァライト九九組', performerConfirmed: true},
  ];
  const resource = {id: 'video-a', title: '少女歌剧 カラオケ', url: 'https://www.bilibili.com/video/BV1QYWgeeE64/?p=1', tagIds: []};
  assert.throws(() => buildRevueLibrary(songs, {}, {songs: {
    'Song A': {resources: [resource]},
    'Song B': {resources: [{...resource, id: 'video-b'}]},
  }}), /重复视频资源/);
});

test('formal library rejects a longer catalog title assigned to a shorter song', () => {
  const songs = [
    {title: 'Star Divine', group: 'スタァライト九九組', performerConfirmed: true},
    {title: '-Star Divine- フィナーレ', group: '舞台・映像特典', performerConfirmed: false},
  ];
  const resource = {id: 'video-finale', title: 'Star Divine フィナーレ 少女歌剧 カラオケ', sourceTitle: 'Star Divine フィナーレ 少女歌剧 カラオケ', url: 'https://www.bilibili.com/video/BV15dizYvEnp/?p=1', tagIds: []};
  assert.throws(() => buildRevueLibrary(songs, {}, {songs: {
    'Star Divine': {resources: [resource]},
  }}), /更具体的曲目/);
});
