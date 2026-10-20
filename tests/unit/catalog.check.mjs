import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('offline seed and generated browser data agree, including current vocal classifications', () => {
  const seed = JSON.parse(readFileSync('src/imported-data.json','utf8'));
  const context = {window:{}};
  vm.runInNewContext(readFileSync('src/imported-data.js','utf8'), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.NICOKARA_IMPORTED)), seed);
  assert.equal(seed.tracks.length,444);
  assert.equal(seed.videos.length,2333);
  assert.deepEqual(seed.videos.find(video => video.id==='video-2').tagIds,['vocal-unmarked']);
});

test('the actual browser filter finds the bundled catalogue and normalizes fullwidth queries', () => {
  const seed = JSON.parse(readFileSync('src/imported-data.json','utf8'));
  const context = vm.createContext({tracks:seed.tracks,selected:[],query:'Ｙｅｓ！ BanG Dream!',filterResultCache:new Map(),
    versionsByTrack:new Map(seed.tracks.map(track=>[track.id,seed.versions.filter(version=>version.trackId===track.id)])),
    videosByVersion:new Map(seed.versions.map(version=>[version.id,seed.videos.filter(video=>video.songVersionId===version.id)])),
    localStorage:{getItem:()=>null},tag:()=>null});
  const state=readFileSync('src/app/core/state.js','utf8');
  vm.runInContext(state.slice(state.indexOf('const norm ='),state.indexOf('\n',state.indexOf('const norm ='))),context);
  vm.runInContext(readFileSync('src/app/core/view.js','utf8'),context);
  const result=context.filter();
  assert.equal(result[0].track.id,'GARUPA-1');
  assert.ok(result[0].versions.some(version=>version.videos.length>0));
  context.query='不存在的歌曲123';
  assert.equal(context.filter().length,0);
});
