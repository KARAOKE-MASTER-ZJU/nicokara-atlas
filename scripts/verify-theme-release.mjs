import https from 'node:https';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const origin='https://47.114.43.254';
const get=path=>new Promise((resolve,reject)=>https.get(origin+path,{rejectUnauthorized:false},res=>{
  const chunks=[]; res.on('data',chunk=>chunks.push(chunk));
  res.on('end',()=>res.statusCode===200?resolve(Buffer.concat(chunks)):reject(new Error(`${path}: ${res.statusCode}`)));
}).on('error',reject));
const hash=value=>createHash('sha256').update(value).digest('hex');
const health=JSON.parse((await get('/api/health')).toString());
assert.equal(health.success,true);
console.log('Online health verified');
const html=(await get('/')).toString();
assert(html.includes('src/skin.js'));
const css=html.match(/href="([^\"]+\.css)"/)?.[1];
assert(css);
for(const path of [css.replace(/^\.\//,'/'),'/src/standalone.js','/src/skin.js']) {
  const remote=await get(path),local=await fs.readFile(`dist${path}`);
  assert.equal(hash(remote),hash(local),`${path} must match the tested build`);
  console.log('Published asset verified:',path);
}
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try {
  for(const skin of ['pink','blue']) for(const width of [390,1440]) {
    const page=await browser.newPage({viewport:{width,height:900},ignoreHTTPSErrors:true});
    const errors=[]; page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(skin=>localStorage.setItem('nicokara-skin',skin),skin);
    await page.goto(origin,{waitUntil:'networkidle'});
    await page.locator('.track-card').first().waitFor();
    assert.equal(await page.locator('html').getAttribute('data-skin'),skin);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.locator('[data-toggle-resources]').first().click();
    await page.locator('.video-list.direct').first().waitFor();
    assert.equal(await page.locator('.video-row .play,.video-meta a,.video-vocal-tags button,.song-play-link .track-performers-inline').count(),0);
    assert(!/bilibili/i.test(await page.locator('.video-meta').first().textContent()));
    const order=await page.locator('.track-actions').first().evaluate(el=>[...el.querySelectorAll('button')].map(button=>button.hasAttribute('data-copy-resource')||button.hasAttribute('data-ktv-video')?'request':button.hasAttribute('data-fav')?'favorite':button.hasAttribute('data-toggle-resources')?'expand':'other'));
    assert.deepEqual(order,['request','favorite','expand']);
    assert.equal(await page.locator('[data-toggle-resources]').first().getAttribute('aria-expanded'),'true');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:`outputs/theme-polish/online-${skin}-${width}.png`});
    await page.locator('[data-account]').click();
    await page.locator('[role=dialog]').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.auth-overlay').count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-account')),true);
    assert.deepEqual(errors,[]);
    console.log(`Online ${skin} ${width}px: resources, dialog and layout verified`);
    await page.close();
  }
} finally { await browser.close(); }
