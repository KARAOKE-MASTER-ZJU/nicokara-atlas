import test from 'node:test';
import assert from 'node:assert/strict';
import {qqCandidates, createQqOriginalLookup} from './qq-originals.mjs';
import {createApi} from '../http/api.mjs';
const song=(mid,name,artist='A')=>({mid,name,singer:[{mid:artist,name:artist}],album:{name:'Album'}});
test('QQ keeps same-name artist conflicts and requires confirmation even for unique results',()=>{
  const result=qqCandidates('X',[],[song('1','X'),song('2','X','B'),song('3','Other'),song('4','X (Live)')]);
  assert.equal(result.status,'conflict');assert.equal(result.candidates.length,2);
  assert(result.candidates.every(c=>c.requiresConfirmation&&c.provider==='qq'));
  assert.equal(qqCandidates('X',[],[song('1','X'),song('2','X')]).candidates.length,1);
  assert.equal(qqCandidates('X',['Alias'],[song('3','Alias')]).status,'unique');
});
test('QQ fixed upstream, caching, coalescing and retry after errors',async()=>{
  let calls=0,fail=true;
  const lookup=createQqOriginalLookup({fetchImpl:async(url,options)=>{
    calls++;assert.equal(url,'https://u.y.qq.com/cgi-bin/musicu.fcg');
    assert.equal(JSON.parse(options.body)['music.search.SearchCgiService'].param.query,'X');
    if(fail)throw Error('offline');
    return {ok:true,json:async()=>({code:0,'music.search.SearchCgiService':{code:0,data:{body:{song:{list:[song('1','X')]}}}}})};
  }});
  await assert.rejects(lookup('X'),{status:502});fail=false;
  const [a,b]=await Promise.all([lookup('X'),lookup('X')]);assert.deepEqual(a,b);await lookup('X');assert.equal(calls,2);
});
test('QQ endpoint requires login, validates input and dispatches to QQ only',async()=>{
  let calls=0;
  const pool={query:sql=>({rows:sql.includes('JOIN profiles')?[{id:'u',username:'User'}]:[]})};
  const api=createApi(pool,{qqOriginalLookup:async()=>{calls++;return {provider:'qq',candidates:[]};},originalLookup:()=>{throw Error('Wrong provider');}});
  const req=(input,auth=true)=>new Request('https://atlas.test/api/qq-originals',{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Cookie:'__Host-atlas_session=valid'}:{})},body:JSON.stringify(input)});
  assert.equal((await api(req({title:'X'},false))).status,401);
  assert.equal((await api(req({title:''}))).status,400);
  assert.equal((await api(req({title:'X',aliases:'bad'}))).status,400);
  const response=await api(req({title:'X'}));assert.equal(response.status,200);assert.equal((await response.json()).provider,'qq');assert.equal(calls,1);
});
