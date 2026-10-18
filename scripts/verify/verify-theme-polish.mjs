import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const library = JSON.parse(await fs.readFile('tests/fixtures/published-library.json', 'utf8'));
const output = 'outputs/theme-polish';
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
    const offscreen = [...document.querySelectorAll('button,input,select,textarea')].filter(el => {
      const b=el.getBoundingClientRect();
      return b.width && b.height && el.checkVisibility() && (b.left < -1 || b.right > innerWidth+1);
    }).map(el=>({text:el.textContent.slice(0,30),class:el.className}));
    const clipped=[...document.querySelectorAll('.filter-panel,.resource-song-panel,.track-card,.auth-dialog,.backup-dialog')].filter(el=>el.checkVisibility()&&el.scrollWidth>el.clientWidth+1).map(el=>({class:el.className,width:el.clientWidth,contentWidth:el.scrollWidth,children:[...el.querySelectorAll('*')].filter(child=>child.checkVisibility()&&child.getBoundingClientRect().right>el.getBoundingClientRect().right).slice(0,6).map(child=>({class:child.className,tag:child.tagName,width:child.getBoundingClientRect().width,text:child.textContent.slice(0,50)}))}));
    return {overflow:document.documentElement.scrollWidth > innerWidth,offscreen:offscreen.slice(0,8),clipped:clipped.slice(0,8)};
  });
  report.push({width,skin,label,...metrics});
  if ([390,820,1440].includes(width)) await page.screenshot({path:`${output}/${skin}-${width}-${label}.png`});
  assert.equal(metrics.overflow, false, `${skin} ${width} ${label}: page overflow`);
  assert.deepEqual(metrics.offscreen, [], `${skin} ${width} ${label}: offscreen controls`);
  assert.deepEqual(metrics.clipped, [], `${skin} ${width} ${label}: clipped panel content`);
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
      assert.equal(await page.locator('html').getAttribute('data-skin'),skin);
      if(width<=700) {
        const targets=await page.locator('.track-actions .song-action-icon').evaluateAll(elements=>elements.map(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})));
        assert(targets.every(box=>box.width>=44&&box.height>=44),'Mobile resource controls are at least 44px');
      }
      await page.locator('#search').focus();
      assert.notEqual(await page.locator('.content>.search-box').evaluate(el=>getComputedStyle(el).boxShadow),'none');
      if(!await page.locator('#filter-panel').isVisible()) await page.locator('[data-filter-toggle]').click();
      await page.locator('#filter-panel [data-tag]').first().click();
      assert.match(await page.locator('[data-filter-toggle]').textContent(),/已选 1/);
      await page.locator('#clear').click();
      assert(!/已选/.test(await page.locator('[data-filter-toggle]').textContent()));
      if(width<=700) await page.locator('[data-filter-toggle]').click();
      await page.locator('[data-toggle-resources]').first().focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-toggle-resources]').first().getAttribute('aria-expanded'),'true');
      assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-toggle-resources')),true);
      await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.uiCopiedText=text;}}}));
      await page.locator('[data-copy-video]').first().click();
      await page.locator('.edit-notice').waitFor();
      assert.equal(await page.locator('.edit-notice').getAttribute('role'),'status');
      assert.match(await page.locator('.edit-notice').textContent(),/已复制/);
      assert(await page.evaluate(()=>window.uiCopiedText.length>0));
      await page.locator('[data-toggle-resources]').first().click();
      assert.equal(await page.locator('[data-toggle-resources]').first().getAttribute('aria-expanded'),'false');

      if(width===1440) {
        await page.mouse.move(4,300);
        await page.mouse.wheel(0,320);
        await page.waitForFunction(()=>scrollY>100);
        await page.evaluate(()=>scrollTo(0,0));
      }
      await page.locator('[data-expand-all]').click();
      await inspect(page,'resources',width,skin);
      assert.equal(await page.locator('.video-row .play').count(),0);
      assert.equal(await page.locator('.video-meta a,.track-performers-inline a,.song-play-link .track-performers-inline').count(),0);
      assert.equal(await page.locator('.video-vocal-tags button,.video-vocal-tags [data-filter-tag]').count(),0);
      assert(await page.locator('.video-info > a[href]').count()>0,'Resource titles remain playable');
      assert(!/bilibili/i.test(await page.locator('.video-meta').first().textContent()));
      if(width<=700 && await page.locator('.song-pagination').count()) {
        const centers=await page.locator('.song-pagination > button,.song-pagination > .page-jump').evaluateAll(elements=>elements.map(el=>{const b=el.getBoundingClientRect();return b.y+b.height/2;}));
        assert(Math.max(...centers)-Math.min(...centers)<2,'Mobile pagination stays on one row');
        if(width===390) {
          await page.evaluate(()=>document.querySelector('.edit-notice')?.remove());
          await page.locator('.song-pagination').screenshot({path:`${output}/${skin}-390-pagination.png`});
        }
      }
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
      const overlap=await page.locator('.batch-selectable .track-head').evaluateAll(heads=>heads.some(head=>{
        const title=head.querySelector('h2').getBoundingClientRect(), checkbox=head.querySelector('.batch-track-choice').getBoundingClientRect();
        return title.left<checkbox.right && title.right>checkbox.left && title.top<checkbox.bottom && title.bottom>checkbox.top;
      }));
      assert.equal(overlap,false,'Batch song checkbox does not overlap the title');
      const resourceOverlap=await page.locator('.batch-selectable .video-row').evaluateAll(rows=>rows.some(row=>{
        const text=row.querySelector('.video-info').getBoundingClientRect(), checkbox=row.querySelector('.batch-resource-choice').getBoundingClientRect();
        return text.left<checkbox.right && text.right>checkbox.left && text.top<checkbox.bottom && text.bottom>checkbox.top;
      }));
      assert.equal(resourceOverlap,false,'Batch resource checkbox does not overlap metadata');
      if(width===390) await page.locator('.track-card').first().screenshot({path:`${output}/${skin}-390-batch-card.png`});
      await page.locator('[data-cancel-edit]').click();
      await page.locator('[data-backup]').click();
      await inspect(page,'backup',width,skin);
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
      assert.equal(await page.locator('[data-skin-choice]').count(),2);
      const alternate=skin==='pink'?'blue':'pink';
      await page.locator('[data-skin-choice="'+alternate+'"]').click();
      assert.equal(await page.locator('html').getAttribute('data-skin'),alternate);
      await page.locator('[data-skin-choice="'+skin+'"]').click();
      await page.locator('[data-logout]').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-auth-close')),true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.auth-overlay').count(),0);
      assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-account')),true);

      assert.deepEqual(errors, [], `${skin} ${width}: browser errors`);
      console.log(`${skin} ${width}x${height}: layout, theme switching and interactions passed`);
      await page.close();
    }
  }
} finally {
  await fs.writeFile(`${output}/report.json`, JSON.stringify(report,null,2));
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
