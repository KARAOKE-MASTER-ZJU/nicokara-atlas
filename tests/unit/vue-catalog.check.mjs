import test from 'node:test';
import assert from 'node:assert/strict';
import {indexCatalog} from '../../apps/web/src/frontend/domain/catalog/index.ts';
import {countCatalogTags, searchCatalog} from '../../apps/web/src/frontend/domain/catalog/search.ts';
import {makeFilterGroups} from '../../apps/web/src/frontend/domain/catalog/facets.ts';
import {parseRuntimeConfig} from '../../apps/web/src/frontend/services/api/runtime-config.ts';
import {bilibiliPlaybackTarget} from '../../apps/web/src/frontend/domain/catalog/playback.ts';

const tag = (id, name, scope, category) => ({id, name, scope, category});
const song = (id, title, tagIds) => ({id, title, tagIds, aliases: []});
const version = (id, trackId, displayName, tagIds) => ({id, trackId, displayName, tagIds});
const video = (id, songVersionId, title, tagIds, available = true) => ({id, songVersionId, title, tagIds, available, url: ''});
const catalog = indexCatalog({
  tags: [
    tag('series-a', '组合 A', 'track', '系列与组合'),
    tag('series-b', '组合 B', 'track', '系列与组合'),
    {...tag('performer-a', '歌手 A', 'songVersion', '歌手/乐队'), aliases: ['Alias A']},
    tag('performer-b', '歌手 B', 'songVersion', '歌手/乐队'),
    tag('uploader-1', '上传者一', 'video', 'UP主'),
    tag('uploader-2', '上传者二', 'video', 'UP主'),
    tag('off', 'Off Vocal', 'video', '人声'),
  ],
  tracks: [song('sa', '星图', ['series-a']), song('sb', '星图续曲', ['series-b']), song('sc', '练习曲', ['series-a'])],
  versions: [
    version('va', 'sa', '歌手 A', ['performer-a']),
    version('vb', 'sb', '歌手 B', ['performer-b']),
    version('vc', 'sc', '歌手 A', ['performer-a']),
  ],
  videos: [
    video('a1', 'va', '星图伴奏 Off Vocal', ['off', 'uploader-1']),
    video('a2', 'va', '星图备用资源', ['off', 'uploader-2'], false),
    video('b1', 'vb', '星图续曲伴奏', ['off', 'uploader-1']),
    video('c1', 'vc', '练习曲示范', ['uploader-1']),
  ],
});

test('同一系列或歌手维度允许任一命中，其他约束必须落在同一资源路径', () => {
  const filter = (...ids) => searchCatalog(catalog, '', ids).map(({song}) => song.id);
  assert.deepEqual(filter('series-a', 'series-b', 'performer-a', 'performer-b', 'off', 'uploader-1'), ['sa', 'sb']);
  assert.deepEqual(filter('series-a', 'performer-b', 'off'), []);
  assert.deepEqual(filter('uploader-1', 'uploader-2'), []);
});

test('搜索匹配歌曲及资源标题，键入全角词仍能找到同一资源', () => {
  const [match, ...others] = searchCatalog(catalog, '星图　ＯＦＦ', []);
  assert.ok(match);
  assert.equal(match.song.id, 'sa');
  assert.deepEqual(match.versions.flatMap(row => row.resources.map(item => item.id)), ['a1']);
  assert.deepEqual(others, []);
  assert.deepEqual(searchCatalog(catalog, '星图', []).map(row => row.song.id), ['sa', 'sb']);
});

test('筛选计数继承原唱标签，不把不可用资源计入可用资源数，并支持标签别名', () => {
  const results = searchCatalog(catalog, '', ['off']);
  const counts = countCatalogTags(catalog, results, true);
  assert.deepEqual([counts.songs.get('off'), counts.resources.get('off')], [2, 2]);
  assert.deepEqual([counts.songs.get('uploader-2'), counts.resources.get('uploader-2')], [1, undefined]);
  assert.deepEqual(
    makeFilterGroups(catalog.tags, new Set(), 'ＡＬＩＡＳ　Ａ', 'performers', counts).flatMap(group => group.labels),
    [{id:'performer-a', name:'歌手 A', songs:1, resources:1}],
  );
});

test('站点公开配置只允许隔离模式或同源 ECS API', () => {
  assert.deepEqual(parseRuntimeConfig({mode:'isolated', apiBase:'/api'}), {mode:'isolated', apiBase:'/api'});
  assert.deepEqual(parseRuntimeConfig({mode:'ecs', apiBase:'/api'}), {mode:'ecs', apiBase:'/api'});
  assert.throws(() => parseRuntimeConfig({mode:'ecs', apiBase:'https://example.invalid/api'}));
});

test('移动端点开 B 站分 P 保持分 P 编号与浏览器回退', () => {
  const url = 'https://www.bilibili.com/video/BV1111111111/?p=3';
  const android = bilibiliPlaybackTarget(url, 'Mozilla/5.0 Android Chrome/130.0 Mobile', 1);
  assert.ok(android?.intent);
  assert.match(android.app, /^intent:\/\/video\/BV1111111111\?page=2/);
  assert.equal(android.web, url);
  assert.equal(bilibiliPlaybackTarget(url, 'iPhone Safari', 5)?.app, 'bilibili://video/BV1111111111?page=2');
  assert.equal(bilibiliPlaybackTarget(url, 'Windows Chrome/130.0', 0), undefined);
});
