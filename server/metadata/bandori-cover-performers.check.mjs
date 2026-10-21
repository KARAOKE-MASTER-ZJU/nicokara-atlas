import test from 'node:test';
import assert from 'node:assert/strict';
import {applyBandoriCoverPerformers} from './bandori-cover-performers.mjs';
function fixture(){return {
 data:{tags:[{id:'bandori-cover',name:'邦多利翻唱',scope:'track'}],tracks:[{id:'t',title:'Song',additionalIds:['source-t'],tagIds:['bandori-cover']}],versions:[{id:'original',trackId:'t',displayName:'Original',tagIds:[],originalArtistSource:{provider:'test'}}],videos:[{id:'video',songVersionId:'original'}]},
 full:{tracks:[{id:'source-t',songType:'cover'}],performers:[{id:'band',name:'MyGO!!!!!',aliases:[]}],versions:[{id:'source-v',trackId:'source-t',performerIds:['band'],sources:[{source:'bestdori',id:'bestdori:music:1',url:'https://bestdori.com/info/songs/1'}]}]}
};}
test('adds source cover versions alongside originals, preserves resource ownership and is idempotent',()=>{
 const {data,full}=fixture(),original=structuredClone(data.versions[0]),videos=structuredClone(data.videos);
 assert.equal(applyBandoriCoverPerformers(data,full).addedVersions,1);
 assert.deepEqual(data.versions[0],original);assert.deepEqual(data.videos,videos);
 assert.equal(data.versions[1].displayName,'MyGO!!!!!');assert.equal(data.versions[1].bandoriCoverSource.sources[0].source,'bestdori');
 const before=structuredClone(data);assert.equal(applyBandoriCoverPerformers(data,full).addedVersions,0);assert.deepEqual(data,before);
 data.versions[1].displayName='Manual';applyBandoriCoverPerformers(data,full);assert.equal(data.versions[1].displayName,'Manual');
});
test('matches by source identity only and rejects missing credits, conflicts and originals',()=>{
 for(const change of [{id:'same-title-only'},{songType:'original'},{typeConflict:true}]){
  const {data,full}=fixture();Object.assign(full.tracks[0],change);assert.equal(applyBandoriCoverPerformers(data,full).addedVersions,0);
 }
 for(const change of [{performerIds:['missing']},{sources:[]},{performerIds:[]}]){
  const {data,full}=fixture();Object.assign(full.versions[0],change);const report=applyBandoriCoverPerformers(data,full);assert.equal(report.addedVersions,0);assert.equal(report.missingCredits.length,1);
 }
});
test('imports all explicit versions including Moenotes alternate vocals and links existing credits without duplicates',()=>{
 const {data,full}=fixture();data.versions.push({id:'manual',trackId:'t',displayName:'MyGO!!!!!',tagIds:[],note:'keep'});
 full.performers.push({id:'person',name:'高松 燈'});
 full.versions.push({id:'another',trackId:'source-t',performerIds:['person'],sources:[{source:'moenotes',id:'moenotes:1:another:1',url:'https://bdon.moe/music/1'}]});
 const report=applyBandoriCoverPerformers(data,full);assert.equal(report.linkedVersions,1);assert.equal(report.addedVersions,1);assert.equal(data.versions[1].note,'keep');assert.equal(data.versions[2].displayName,'高松 燈');
});
