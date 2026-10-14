import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceCandidateQuery,prepareNewResourceParts,planSourceImport} from './new-resource-rules.mjs';
import {matchesSongTitle} from './search-rules.mjs';
import {benchmarkSongs,filterCandidate} from './search-benchmark.mjs';

test('format-only pages use the parent without swallowing another song name',()=>{
 const item={bvid:'BVformat',title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'【off vocal】'},{page:2,part:'原唱+罗马音'},{page:3,part:'Song Beta off vocal'}]};
 assert.equal(sourceCandidateQuery(item,item.parts[0]),item.title);
 assert.equal(sourceCandidateQuery(item,item.parts[1]),item.title);
 assert.equal(sourceCandidateQuery(item,item.parts[2]),'Song Beta off vocal');
 assert.deepEqual(prepareNewResourceParts('Song Alpha',item).map(p=>p.page),[1,2]);
 assert.deepEqual(planSourceImport([{id:'alpha',title:'Song Alpha'},{id:'beta',title:'Song Beta'}],item).map(p=>p.trackId),['alpha','alpha','beta']);
});
test('one-page export filename may use a complete parent title, with global song conflict protection',()=>{
 const tracks=[{id:'alpha',title:'Song Alpha'},{id:'beta',title:'Song Beta'}];
 const item={bvid:'BVexport',title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'render_20261015_final'}]};
 assert.equal(prepareNewResourceParts('Song Alpha',item).length,1);
 assert.equal(planSourceImport(tracks,item)[0].trackId,'alpha');
 item.parts[0].part='Song Beta';assert.equal(planSourceImport(tracks,item)[0].trackId,'beta');
 assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts[0].part='Song Beta.mp4';assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts[0].part='render_Song Beta';assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts.push({page:2,part:'render_02'});assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
});
test('an artist sharing a song title must not take over its other songs',()=>{
 const tracks=[{id:'ave',title:'Ave Mujica'},{id:'kiss',title:'KiLLKiSS'}];
 const versions=[{trackId:'ave',displayName:'Ave Mujica'},{trackId:'kiss',displayName:'Ave Mujica'}];
 for(const title of ['【ニコカラ】Ave Mujica - KiLLKiSS','【ニコカラ】Ave Mujica「KiLLKiSS」','【Ave Mujica】KiLLKiSS【カラオケ】']){
  assert.equal(planSourceImport(tracks,{title,parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'kiss',title);
 }
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Ave Mujica - Ave Mujica',parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'ave');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】自用 动画Ave Mujica ed KiLLKiSS——Ave Mujica',parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'kiss');
});
test('credited short titles require a complete known performer',()=>{
 assert(matchesSongTitle('【卡拉OK字幕】栞 by MyGO!!!!! [BanG Dream]','栞',true,['MyGO!!!!!'],false));
 assert(!matchesSongTitle('【卡拉OK字幕】栞 by Unknown [BanG Dream]','栞',true,['MyGO!!!!!'],false));
 assert(!matchesSongTitle('【卡拉OK字幕】栞 by MyGO!!!!!Another','栞',true,['MyGO!!!!!'],false));
});
test('known artist prefixes preserve song boundaries',()=>{
 assert(matchesSongTitle("【カラオケ】Poppin'Party - アニバーサリー",'アニバーサリー',true,["Poppin'Party"],false));
 assert(!matchesSongTitle("【カラオケ】Poppin'Party - アニバーサリー別曲",'アニバーサリー',true,["Poppin'Party"],false));
});
test('benchmark selection excludes unreviewed positives and does not feed reference identities into filters',()=>{
 const library={tracks:[{id:'a',title:'Alpha',tagIds:['bandori-cover']}],versions:[{id:'v',trackId:'a',displayName:'Singer'}],videos:[{songVersionId:'v',platform:'Bilibili',url:'https://www.bilibili.com/video/BVpositive/',tagIds:[]},{songVersionId:'v',platform:'Bilibili',url:'https://www.bilibili.com/video/BVunknown/',tagIds:['pending-review']}]};
 const [song]=benchmarkSongs(library);assert.equal(song.resources.length,1);
 assert(!filterCandidate(song,{bvid:'BVpositive',title:'【ニコカラ】Other',tag:''},'parts'));
});
