import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const library = JSON.parse(await fs.readFile('tests/fixtures/published-library.json', 'utf8'));
const output = 'outputs/minimal-ui';
await fs.mkdir(output, {recursive:true});
const root = path.resolve('dist');
const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    const url = new URL(req.url, 'http://localhost');
    const file = path.resolve(root, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
    res.setHeader('Content-Type', {'.css':'text/css','.js':'application/javascript','.png':'image/png','.html':'text/html'}[path.extname(file)] || 'application/octet-stream');
    res.end(await fs.readFile(file));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({headless:true, channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
const report = [];

async function inspect(page, label, width, skin) {
  const metrics = await page.evaluate(() => {
    const rgb = value => {
      const numbers = value.match(/[\d.]+/g)?.map(Number);
      if (!numbers) return null;
      if (value.startsWith('color(srgb')) return [...numbers.slice(0,3).map(n=>n*255), numbers[3] ?? 1];
      return value.startsWith('rgb') ? [...numbers.slice(0,3),numbers[3] ?? 1] : null;
    };
    const luminance = values => values.slice(0,3).map(c => c/255).map(c => c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4).reduce((n,c,i)=>n+c*[.2126,.7152,.0722][i],0);
    const brand = getComputedStyle(document.querySelector('.brand strong')).color;
    const threshold = luminance(rgb(brand));
    const dark = [];
    for (const el of document.querySelectorAll('body *')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || !el.checkVisibility()) continue;
      const style = getComputedStyle(el);
      for (const property of ['color','backgroundColor','borderTopColor','borderBottomColor','borderLeftColor','borderRightColor']) {
        const color = rgb(style[property]);
        if (!color || color[3]===0 || color.slice(0,3).every(c=>c===0)) continue;
        // Transparent accents become lighter over the white canvas.
        const composite = color.slice(0,3).map(c=>c*color[3]+255*(1-color[3]));
        if (luminance(composite)+.002 < threshold) dark.push({element:el.tagName,class:el.className,property,value:style[property]});
      }
    }
    const offscreen = [...document.querySelectorAll('button,input,select,textarea')].filter(el => {
      const b=el.getBoundingClientRect();
      return b.width && b.height && el.checkVisibility() && (b.left < -1 || b.right > innerWidth+1);
    }).map(el=>({text:el.textContent.slice(0,30),class:el.className}));
    const clipped=[...document.querySelectorAll('.filter-panel,.resource-song-panel,.track-card,.auth-dialog,.backup-dialog')].filter(el=>el.checkVisibility()&&el.scrollWidth>el.clientWidth+1).map(el=>({class:el.className,width:el.clientWidth,contentWidth:el.scrollWidth,children:[...el.querySelectorAll('*')].filter(child=>child.checkVisibility()&&child.getBoundingClientRect().right>el.getBoundingClientRect().right).slice(0,6).map(child=>({class:child.className,tag:child.tagName,width:child.getBoundingClientRect().width,text:child.textContent.slice(0,50)}))}));
    return {overflow:document.documentElement.scrollWidth > innerWidth,offscreen:offscreen.slice(0,8),clipped:clipped.slice(0,8),dark:dark.slice(0,12),brand};
  });
  report.push({width,skin,label,...metrics});
  if ([390,820,1440].includes(width)) await page.screenshot({path:`${output}/${skin}-${width}-${label}.png`});
  assert.equal(metrics.overflow, false, `${skin} ${width} ${label}: page overflow`);
  assert.deepEqual(metrics.offscreen, [], `${skin} ${width} ${label}: offscreen controls`);
  assert.deepEqual(metrics.clipped, [], `${skin} ${width} ${label}: clipped panel content`);
  assert.deepEqual(metrics.dark, [], `${skin} ${width} ${label}: colors darker than wordmark`);
}

try {
  for (const skin of ['pink','blue']) {
    for (const [width,height] of [[320,740],[390,844],[430,932],[768,1024],[820,1180],[1024,768],[1366,768],[1440,900],[1920,1080],[2560,1440],[3440,1440]]) {
      if(process.argv.length>2&&!process.argv.slice(2).map(Number).includes(width))continue;
      const page=await browser.newPage({viewport:{width,height}});
      const errors=[];
      page.on('pageerror', e=>errors.push(e.stack));
      await page.addInitScript(skin=>localStorage.setItem('nicokara-skin',skin),skin);
      await page.route('**/api/**', route => {
        const url=route.request().url();
        if (url.includes('/api/library')) return route.fulfill({json:{data:library,version:'fixture'}});
        if (url.endsWith('/users/session')) return route.fulfill({json:{username:'UI Preview'}});
        if (url.endsWith('/favorites')) return route.fulfill({json:[]});
        if (url.includes('/resource-jobs')) return route.fulfill({json:null});
        if (url.includes('/import-reviews')) return route.fulfill({json:{items:[],total:0}});
        return route.fulfill({json:null});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`, {waitUntil:'networkidle'});
      await page.waitForFunction(()=>currentUser==='UI Preview');
      await inspect(page,'library',width,skin);
      if(width===1440) {
        await page.mouse.move(4,300);
        await page.mouse.wheel(0,320);
        await page.waitForFunction(()=>scrollY>100);
        await page.evaluate(()=>scrollTo(0,0));
      }
      await page.locator('[data-expand-all]').click();
      await inspect(page,'resources',width,skin);
      if(width<=700) {
        await page.locator('[data-filter-toggle]').click();
        await inspect(page,'filters',width,skin);
        await page.locator('[data-filter-toggle]').click();
      }
      await page.locator('#search').fill('不存在的歌曲UI验证');
      await page.locator('.empty').waitFor();
      await inspect(page,'empty',width,skin);
      await page.locator('#search').fill('');
      await page.locator('.track-card').first().waitFor();
      await page.locator('[data-edit-mode]').click();
      await page.locator('.batch-mode-button').click();
      await page.locator('[data-batch-all]').click();
      await inspect(page,'edit-batch',width,skin);
      await page.locator('[data-cancel-edit]').click();
      await page.locator('[data-backup]').click();
      await inspect(page,'backup',width,skin);
      assert.deepEqual(await page.locator('.auth-overlay,.backup-overlay').evaluate(el=>({background:getComputedStyle(el).backgroundColor,blur:getComputedStyle(el).backdropFilter})),{background:'rgba(0, 0, 0, 0)',blur:'blur(8px)'});
      await page.locator('[data-auth-close]').click();
      await page.locator('[data-admin-page]').click();
      await inspect(page,'recording',width,skin);
      if([390,820,1440].includes(width)) {
        const list=page.locator('.resource-song-list');
        await list.scrollIntoViewIfNeeded();
        const box=await list.boundingBox();
        const outer=await page.evaluate(()=>scrollY);
        await page.mouse.move(box.x+box.width/2,Math.max(10,Math.min(height-10,box.y+box.height/2)));
        await page.mouse.wheel(0,240);
        await page.waitForFunction(()=>document.querySelector('.resource-song-list').scrollTop>0);
        assert.equal(await page.evaluate(()=>scrollY),outer,'Matching songs scroll independently');
        // At either end, wheel events must not chain to the main page.
        for(const [edge,delta] of [['bottom',240],['top',-240]]) {
          await list.evaluate((el,edge)=>{el.scrollTop=edge==='top'?0:el.scrollHeight;},edge);
          await page.mouse.wheel(0,delta);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          assert.equal(await page.evaluate(()=>scrollY),outer,`${edge} boundary stays inside song list`);
        }
        const inner=await list.evaluate(el=>el.scrollTop);
        await page.mouse.move(4,Math.min(500,height-10));
        await page.mouse.wheel(0,-240);
        await page.waitForFunction(outer=>scrollY<outer,outer);
        assert.equal(await list.evaluate(el=>el.scrollTop),inner,'Blank space only scrolls the main page');
        if(!await page.locator('#resource-filter-panel').isVisible())await page.locator('[data-resource-filter-toggle]').click();
        await page.locator('#resource-filter-panel .tag-search').screenshot({path:`${output}/${skin}-${width}-recording-tag-search.png`});
      }
      await page.locator('[data-account]').click();
      await inspect(page,'account',width,skin);
      assert.deepEqual(errors, [], `${skin} ${width}: browser errors`);
      console.log(`${skin} ${width}x${height}: layout, palette and interactions passed`);
      await page.close();
    }
  }
} finally {
  await fs.writeFile(`${output}/report.json`, JSON.stringify(report,null,2));
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
