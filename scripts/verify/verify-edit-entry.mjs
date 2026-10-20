import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const fixture=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try {
  for(const width of [390,1440]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    await page.route('**/api/**',route=>{
      const url=route.request().url();
      if(url.endsWith('/users/session'))return route.fulfill({json:{username:'EditTest'}});
      if(url.endsWith('/favorites'))return route.fulfill({json:[]});
      if(url.includes('/api/library'))return route.fulfill({json:{data:fixture,version:'fixture'}});
      return route.fulfill({json:null});
    });
    await page.goto(pathToFileURL(path.resolve('dist/index.html')).href,{waitUntil:'networkidle'});
    await page.waitForFunction(()=>currentUser==='EditTest');
    await page.locator('[data-edit-mode]').click();
    await page.locator('[data-cancel-edit]').waitFor();
    assert.equal(await page.evaluate(async()=>await hasVersionBackup()),true,'First entry creates initial backup');
    await page.locator('[data-cancel-edit]').click();
    const measurement=await page.evaluate(async()=>{
      const db=await openHistoryDb();
      await new Promise((resolve,reject)=>{const tx=db.transaction('versions','readwrite');for(let i=0;i<20;i++)tx.objectStore('versions').add({data:{tags,tracks,versions,videos,favorites}});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
      db.close();
      const start=performance.now();await listVersionBackups();const readAllMs=performance.now()-start;
      const countStart=performance.now();await hasVersionBackup();const countMs=performance.now()-countStart;
      window.backupReads=0;const original=IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll=function(...args){if(this.name==='versions')window.backupReads++;return original.apply(this,args);};
      return {readAllMs:Math.round(readAllMs),countMs:Math.round(countMs)};
    });
    for(let i=0;i<3;i++){
      await page.locator('[data-edit-mode]').click();await page.locator('[data-cancel-edit]').waitFor();
      await page.evaluate(()=>{tracks[0].title='Draft mutation';});
      await page.locator('[data-cancel-edit]').click();
      assert.equal(await page.evaluate(()=>tracks[0].title),fixture.tracks[0].title);
    }
    assert.equal(await page.evaluate(()=>window.backupReads),0,'Edit entry never reads complete backups');
    assert.equal(await page.evaluate(async()=> (await listVersionBackups()).length),21,'Existing history remains intact');
    console.log(`${width}px: initial backup, repeated entry, cancel restoration passed; history read ${measurement.readAllMs}ms, count ${measurement.countMs}ms`);
    await page.close();
  }
} finally { await browser.close(); }
