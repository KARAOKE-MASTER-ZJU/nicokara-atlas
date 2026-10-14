import assert from 'node:assert/strict';
import test from 'node:test';
import {loadPublicLibrary} from './public-library-preview.mjs';

test('public library preview uses only an anonymous read request', async () => {
  let called = false;
  const library = {tags: [], tracks: [], versions: [], videos: []};
  const actual = await loadPublicLibrary(async (url, options) => {
    called = true;
    assert.equal(url, 'https://nshiro.umi-cv.com/api/library');
    assert.equal(options.method, 'GET');
    assert.deepEqual(options.headers, {Accept: 'application/json'});
    assert.equal(options.body, undefined);
    assert.equal(options.credentials, undefined);
    return {ok: true, json: async () => ({data: library})};
  });
  assert.equal(called, true);
  assert.equal(actual, library);
});

test('public library preview rejects incomplete responses', async () => {
  await assert.rejects(loadPublicLibrary(async () => ({ok: true, json: async () => ({data: {tags: []}})})), /incomplete/);
});
