import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function setup(entries = {}, stored = {}) {
  const legacyValues = new Map(Object.entries(entries)), durable = new Map(Object.entries(stored));
  let fail = false;
  const legacy = {getItem:k=>legacyValues.get(k)??null,removeItem:k=>legacyValues.delete(k),setItem(){throw new Error('Quota exceeded');}};
  const db = {transaction(name,mode) {
    const pending = new Map(durable), tx = {};
    tx.objectStore = () => ({put:(v,k)=>pending.set(k,v),delete:k=>pending.delete(k),get(k){const req={};queueMicrotask(()=>{req.result=durable.get(k);req.onsuccess?.();});return req;}});
    setTimeout(()=>{if(mode==='readwrite' && fail){tx.onabort?.();return;}if(mode==='readwrite'){durable.clear();for(const [k,v] of pending)durable.set(k,v);}tx.oncomplete?.();},0);
    return tx;
  }};
  const indexed={open(){const req={};queueMicrotask(()=>{req.result=db;req.onsuccess();});return req;}};
  const context=vm.createContext({window:{}});
  vm.runInContext(fs.readFileSync('src/app/library/library-storage.js','utf8'),context);
  return {cache:context.window.NicokaraLibraryStorage.create({legacy,indexed}),legacyValues,durable,setFail:v=>{fail=v;}};
}
test('oversized legacy library migrates with dirty flag and baseline; no localStorage writes',async()=>{
  const big='x'.repeat(6*1024*1024), entries={'nicokara-library':big,'nicokara-library-dirty':'1','nicokara-library-baseline':'{"version":"old"}','nicokara-favorites':'["song"]'};
  const app=setup(entries);await app.cache.initialize();
  assert.equal(app.cache.getItem('nicokara-library'),big);
  assert.equal(app.durable.get('nicokara-library-dirty'),'1');
  assert.equal(app.durable.get('nicokara-library-baseline'),' {"version":"old"}'.trim());
  assert.equal(app.legacyValues.get('nicokara-library'),undefined);
  assert.equal(app.legacyValues.get('nicokara-favorites'),'["song"]');
});
test('failed migration retains original pending edits and baseline',async()=>{
  const app=setup({'nicokara-library':'pending','nicokara-library-dirty':'1'});app.setFail(true);
  await assert.rejects(app.cache.initialize(),/保存失败/);
  assert.equal(app.legacyValues.get('nicokara-library'),'pending');assert.equal(app.durable.size,0);
});
test('queued library edits are durable in order, survive reload, and clear dirty atomically',async()=>{
  const app=setup();await app.cache.initialize();app.cache.setItem('nicokara-library','first');app.cache.setItem('nicokara-library-dirty','1');app.cache.setItem('nicokara-library','latest');
  assert.equal(app.cache.saving,true);await app.cache.flush();assert.equal(app.cache.saving,false);
  const reload=setup({},Object.fromEntries(app.durable));await reload.cache.initialize();assert.equal(reload.cache.getItem('nicokara-library'),'latest');assert.equal(reload.cache.getItem('nicokara-library-dirty'),'1');
  app.cache.setItem('nicokara-library-baseline','new');app.cache.removeItem('nicokara-library-dirty');await app.cache.flush();assert.equal(app.durable.has('nicokara-library-dirty'),false);assert.equal(app.durable.get('nicokara-library-baseline'),'new');
});
test('write failures are reported by flush without losing the previous durable copy; retry works',async()=>{
  const app=setup({}, {'nicokara-library':'old'});await app.cache.initialize();app.setFail(true);app.cache.setItem('nicokara-library','new');await assert.rejects(app.cache.flush(),/保存失败/);assert.equal(app.durable.get('nicokara-library'),'old');assert.equal(app.cache.saving,true);
  app.setFail(false);app.cache.setItem('nicokara-library','new');await app.cache.flush();assert.equal(app.durable.get('nicokara-library'),'new');assert.equal(app.cache.saving,false);
});
