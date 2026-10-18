import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {exactHomonymGroups} from '../maintenance/exact-homonyms.mjs';
const write=JSON.parse(JSON.parse(await fs.readFile('outputs/exact-homonyms-20261010-write-result.json','utf8')).stdout);
const before=JSON.parse(await fs.readFile('outputs/exact-homonyms-20261010-before-write.json','utf8'));
const require=createRequire(import.meta.url),{chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined}),id='audit-exact-same-title',errors=[];
try{const page=await browser.newPage({viewport:{width:1440,height:1000},ignoreHTTPSErrors:true});page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{assert.ok(['GET','OPTIONS'].includes(route.request().method()));return route.continue();});
 await page.goto('https://47.114.43.254/',{waitUntil:'networkidle',timeout:60000});
 const response=await page.request.get('https://47.114.43.254/api/library');assert.ok(response.ok());const live=await response.json();await fs.writeFile('outputs/exact-homonyms-20261010-live.json',JSON.stringify(live));
 const expected=exactHomonymGroups(live.data.tracks).flatMap(g=>g.tracks.map(t=>t.id)).sort(),tagged=live.data.tracks.filter(t=>t.tagIds.includes(id)).map(t=>t.id).sort();assert.deepEqual(tagged,expected);assert.equal(tagged.length,38);
 let preservedAtRead=false;if(live.version===write.version){const restored=structuredClone(live.data);restored.tags=restored.tags.filter(t=>t.id!==id);for(const t of restored.tracks)t.tagIds=t.tagIds.filter(x=>x!==id);assert.deepEqual(restored,before.data);preservedAtRead=true;}
 const chip=page.locator(`.tag-groups [data-tag="${id}"]`);await chip.waitFor({state:'attached',timeout:60000});await page.locator('#tagQuery').fill('同名歌曲');await chip.click();await page.locator('[data-page-size]').selectOption('50');
 assert.equal(await page.locator('.track-card').count(),38);assert.equal(await page.locator(`.track-card [data-filter-tag="${id}"]`).count(),38);assert.equal(await page.locator(`.track-card:not(:has([data-filter-tag="${id}"]))`).count(),0);
 const toolbar=await page.locator('.results-toolbar').innerText();await page.screenshot({path:'outputs/exact-homonyms-20261010-live.png'});assert.deepEqual(errors,[]);
 const report={success:true,version:live.version,writeVersion:write.version,strictMatching:true,groups:exactHomonymGroups(live.data.tracks).length,tagged:tagged.length,allSongLabelsVisible:true,filterWorking:true,preservedAtRead,concurrentUpdates:live.version!==write.version,toolbar,errors};
 await fs.writeFile('outputs/exact-homonyms-20261010-verification.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await browser.close();}
