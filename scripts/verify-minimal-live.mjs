import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const origin='https://47.114.43.254';
const healthResponse=await fetch(`${origin}/api/health`);
assert.equal(healthResponse.status,200);
const health=await healthResponse.json();
const html=await (await fetch(origin)).text();
const localHtml=await fs.readFile('dist/index.html','utf8');
const cssPath=localHtml.match(/href="([^"\s]+\.css)"/)[1];
assert.ok(html.includes(cssPath),'Published HTML references the current CSS build');
const hash=data=>createHash('sha256').update(data).digest('hex');
const assets=[];
for(const asset of [cssPath,'/src/overlay-scrollbars.js']) {
  const response=await fetch(new URL(asset,origin));
  assert.equal(response.status,200);
  const remote=Buffer.from(await response.arrayBuffer());
  const local=await fs.readFile(`dist/${asset.replace(/^\//,'')}`);
  assert.equal(hash(remote),hash(local),`Published asset matches: ${asset}`);
  assets.push({path:asset,sha256:hash(remote)});
}
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
const screens=[];
try {
  for(const width of [390,820,1440]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',route=>['GET','HEAD','OPTIONS'].includes(route.request().method())?route.continue():route.abort());
    const response=await page.goto(origin,{waitUntil:'networkidle'});
    assert.equal(response.status(),200);
    await page.waitForFunction(()=>document.querySelector('.sync-status')?.dataset.state==='synced');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const arrow=await page.locator('.resource-toggle').first().evaluate(el=>getComputedStyle(el,'::before').borderRightColor);
    assert.equal(arrow,'rgb(0, 0, 0)');
    await page.mouse.move(4,300);await page.mouse.wheel(0,240);
    await page.waitForFunction(()=>scrollY>0);
    await page.evaluate(()=>scrollTo(0,0));
    await page.screenshot({path:`outputs/minimal-ui/live-${width}.png`});
    assert.deepEqual(errors,[]);
    screens.push({width,blankSpaceWheel:true,blackArrow:true,overflow:false,errors});
    await page.close();
  }
} finally {await browser.close();}
const report={origin,checkedAt:new Date().toISOString(),health,assets,screens};
await fs.writeFile('outputs/minimal-ui/live-report.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
