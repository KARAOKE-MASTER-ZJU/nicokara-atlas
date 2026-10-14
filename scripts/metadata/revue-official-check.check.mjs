import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRevueOfficialUpdates} from './revue-official-check.mjs';

test('official update check reads only recent music pages without importing them', async () => {
  const calls = [];
  const fetcher = async url => {
    calls.push(String(url));
    if (String(url).endsWith('/wp-json/')) return new Response(JSON.stringify({routes: {'/wp/v2/posts': {}}}), {headers: {'Content-Type': 'application/json'}});
    return new Response(JSON.stringify([
      {id: 1, date: '2026-10-15', link: 'https://revuestarlight.com/news/1/', title: {rendered: '新シングル CD 発売'}},
      {id: 3, date: '2026-10-15', link: 'https://revuestarlight.com/news/3/', title: {rendered: '情報まとめ'}, content: {rendered: '<a href="https://revuestarlight.com/music/new_release/">詳細</a>'}},
      {id: 2, date: '2026-10-15', link: 'https://revuestarlight.com/news/2/', title: {rendered: 'イベント開催'}},
    ]), {headers: {'X-WP-TotalPages': '1'}});
  };
  const report = await checkRevueOfficialUpdates({since: '2026-10-14', catalog: [], fetcher});
  assert.equal(report.updates.length, 2);
  assert.match(calls[1], /after=2026-10-14T00%3A00%3A00/);
  assert.equal(report.updates[0].title, '新シングル CD 発売');
  assert.deepEqual(report.updates[1].musicLinks, ['https://revuestarlight.com/music/new_release/']);
});

test('official API failure is an error rather than an empty update result', async () => {
  await assert.rejects(checkRevueOfficialUpdates({since: '2026-10-14', fetcher: async () => new Response('missing', {status: 404})}), /HTTP 404/);
});
