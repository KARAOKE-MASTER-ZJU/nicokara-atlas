import test from 'node:test';
import assert from 'node:assert/strict';
import {readSourcePage} from '../../worker/source-import.mjs';
import {resolveSubscriptionInfo,refreshSubscriptionInfo} from './subscription-info.mjs';
const policy={run:async operation=>operation()};
const request=(kind,input)=>new Request('https://atlas.test/api/bilibili-source?'+new URLSearchParams({kind,input,metadata:'1'}));
test('season name and owner are resolved without assigning a different video owner',async()=>{
 const response=await readSourcePage(request('season','https://space.bilibili.com/123/lists/456?type=season'),{policy,fetcher:async url=>Response.json({code:0,data:url.includes('/view?')?{owner:{mid:123,name:'Test UP'}}:{meta:{name:'Collection',mid:123},archives:[{bvid:'BV1fpv6BaEHD'}],page:{total:42}}})});
 const {sourceInfo}=await response.json();assert.equal(sourceInfo.title,'Collection');assert.equal(sourceInfo.ownerName,'Test UP');assert.equal(sourceInfo.ownerId,'123');assert.equal(sourceInfo.count,42);
 const other=await readSourcePage(request('season','https://space.bilibili.com/123/lists/456?type=season'),{policy,fetcher:async url=>Response.json({code:0,data:url.includes('/view?')?{owner:{mid:999,name:'Wrong UP'}}:{meta:{name:'Collection'},archives:[{bvid:'BV1fpv6BaEHD'}],page:{total:1}}})});
 assert.equal((await other.json()).sourceInfo.ownerName,'');
});
test('favorite uses collection upper and series uses its own metadata',async()=>{
 const favorite=await readSourcePage(request('favorite','https://space.bilibili.com/123/favlist?fid=456'),{policy,fetcher:async()=>Response.json({code:0,data:{info:{title:'Fav',media_count:0,upper:{mid:123,name:'UP'}},medias:[]}})});
 assert.equal((await favorite.json()).sourceInfo.ownerName,'UP');
 const series=await readSourcePage(request('series','https://space.bilibili.com/123/lists/456?type=series'),{policy,fetcher:async url=>Response.json({code:0,data:url.includes('/series/series?')?{meta:{name:'Series',mid:123}}:{archives:[],page:{total:0}}})});
 assert.equal((await series.json()).sourceInfo.title,'Series');
});
test('failed metadata never invents a title and save resolver does not trust client metadata',async()=>{
 await assert.rejects(resolveSubscriptionInfo('https://space.bilibili.com/123/favlist?fid=456',{read:async()=>Response.json({message:'private'},{status:502})}),/private/);
 const calls=[];const result=await refreshSubscriptionInfo({query:async(...args)=>calls.push(args)},{id:'test',config:{input:'https://evil.example'}});
 assert(result.error);assert.equal(calls.length,1);assert(calls[0][0].includes('sourceInfoError'));
});
