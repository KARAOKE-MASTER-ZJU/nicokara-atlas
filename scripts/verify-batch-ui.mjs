import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];let writes=0;page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{if(route.request().method()==='GET'&&route.request().url().includes('/api/library'))return route.fulfill({json:{data:library,version:'fixture'}});writes++;return route.abort();});
 await page.goto(pathToFileURL(path.resolve('dist/index.html')).href,{waitUntil:'networkidle'});
 await page.getByRole('button',{name:'批量选择',exact:true}).click();await page.locator('[data-batch-all]').click();
 assert.equal(await page.locator('[data-batch-track]:checked').count(),50);assert.match(await page.locator('[data-batch-count]').innerText(),/已选 50 首歌曲/);
 await page.locator('[data-song-page="2"]').click();assert.equal(await page.locator('[data-batch-track]:checked').count(),0);
 await page.locator('[data-batch-resources]').click();const before=await page.locator('[data-batch-video]:checked').count();assert.ok(before>0);
 await page.locator('[data-batch-video]').first().uncheck({force:true});assert.equal(await page.locator('[data-batch-video]:checked').count(),before-1);
 await page.getByRole('button',{name:'退出批量',exact:true}).click();await page.locator('[data-edit-mode]').click();await page.getByRole('button',{name:'批量选择',exact:true}).click();
 await page.locator('[data-batch-all]').click();assert.equal(await page.locator('[data-batch-track]:checked').count(),50);
 page.once('dialog',dialog=>dialog.accept());await page.locator('[data-batch-delete]').click();assert.ok((await page.locator('.results-toolbar').innerText()).includes(`${library.tracks.length-50} 首歌曲`));
 await page.locator('[data-cancel-edit]').click();assert.ok((await page.locator('.results-toolbar').innerText()).includes(`${library.tracks.length} 首歌曲`));assert.equal(writes,0);
 await page.locator('[data-edit-mode]').click();await page.getByRole('button',{name:'批量选择',exact:true}).click();await page.locator('[data-batch-all]').click();await page.screenshot({path:'outputs/batch-edit-ui.png'});
 assert.deepEqual(errors,[]);console.log(JSON.stringify({success:true,checks:['current page only','page change clears selection','individual resource selection','bulk deletion cascades','cancel restores songs','no production writes'],pageErrors:errors}));
}finally{await browser.close();}
