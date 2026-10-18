import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const before=JSON.parse(await fs.readFile('outputs/library-audit-20261010-snapshot.json','utf8')).data;
const live=JSON.parse(await fs.readFile('outputs/library-audit-tags-20261010-live.json','utf8'));
const plan=JSON.parse(await fs.readFile('outputs/audit-tags-20261010-plan.json','utf8'));
const auditIds=plan.definitions.map(t=>t.id),restored=structuredClone(live.data);
restored.tags=restored.tags.filter(t=>!auditIds.includes(t.id));
for(const v of restored.videos)v.tagIds=v.tagIds.filter(id=>!auditIds.includes(id));
assert.deepEqual(restored,before,'All original library records preserved');
for(const id of auditIds){const expected=plan.plans.filter(p=>p.tag===id).map(p=>p.id).sort();const actual=live.data.videos.filter(v=>v.tagIds.includes(id)).map(v=>v.id).sort();assert.deepEqual(actual,expected);}
const require=createRequire(import.meta.url),{chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
const errors=[],checks=[];
try{const page=await browser.newPage({viewport:{width:1440,height:1000},ignoreHTTPSErrors:true});page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/**',route=>{assert.ok(['GET','OPTIONS'].includes(route.request().method()),'Verification must not write');return route.continue();});
await page.goto('https://47.114.43.254/',{waitUntil:'networkidle',timeout:60000});
for(const id of auditIds){if(await page.locator('#clear').isVisible())await page.locator('#clear').click();const chip=page.locator(`.tag-groups [data-tag="${id}"]`);await chip.waitFor({state:'attached',timeout:60000});
const label=plan.definitions.find(t=>t.id===id).name;await page.locator('#tagQuery').fill(label);await chip.waitFor({state:'visible'});await chip.click();
await page.locator('[data-expand-all]').click();await page.locator(`[data-resource-id] [data-filter-tag="${id}"]`).first().waitFor({state:'visible'});
const rows=await page.locator('.video-row').count();assert.ok(rows>0);assert.equal(await page.locator(`.video-row:not(:has([data-filter-tag="${id}"]))`).count(),0);
checks.push({tag:id,label,displayedResources:rows,toolbar:await page.locator('.results-toolbar').innerText()});
await page.screenshot({path:`outputs/audit-tags-${id}-live.png`});}
assert.deepEqual(errors,[]);
const report={success:true,version:live.version,originalLibraryPreserved:true,counts:Object.fromEntries(auditIds.map(id=>[id,live.data.videos.filter(v=>v.tagIds.includes(id)).length])),checks,errors};
await fs.writeFile('outputs/audit-tags-20261010-live-verification.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await browser.close();}
