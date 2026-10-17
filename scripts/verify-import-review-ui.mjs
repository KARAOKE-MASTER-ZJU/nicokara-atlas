import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import http from 'node:http';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
const server=http.createServer(async(req,res)=>{
 try{const file=path.join(path.resolve('dist'),req.url==='/'?'index.html':decodeURIComponent(new URL(req.url,'http://localhost').pathname));const body=await fs.readFile(file);res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'text/html');res.end(body);}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:950}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',r=>r.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{
   tags.splice(0,tags.length,{id:'performer-old',name:'日高愛',scope:'songVersion',category:'performer'},{id:'project-existing',name:'测试企划',aliases:['企划别名'],scope:'track',category:'企划'},{id:'group-existing',name:'测试组合',scope:'track',category:'シリーズ'});
   tracks.splice(0,tracks.length,{id:'old',title:'ALIVE',aliases:[],note:'',tagIds:[]});
   versions.splice(0,versions.length,{id:'old-v',trackId:'old',displayName:'日高愛',note:'',tagIds:['performer-old']});videos.splice(0);
   librarySync=null;saveVersionBackup=async()=>{};
   currentUser='TestUser';page='admin';rebuildIndexes();render();
  });
  await page.locator('#aTitle').fill('ALIVE');await page.locator('#aPerformer').fill('Morfonica、歌手B');
  await page.locator('#aProject').fill('企划别名、测试企划、新企划');await page.locator('#aGroup').fill('测试组合、新组合');
  assert.equal(await page.locator('#aProjectOptions option').count(),1);
  await page.locator('#bilibiliSearchButton').click();
  const songTags=await page.evaluate(()=>tracks.at(-1).tagIds.filter(id=>id!=='audit-exact-same-title').map(id=>tags.find(t=>t.id===id)));
  assert.deepEqual(songTags.filter(t=>['企划','系列与组合','シリーズ'].includes(t.category)).map(t=>t.name),['测试企划','新企划','测试组合','新组合']);
  assert.ok(songTags.every(t=>t.scope==='track'));
  assert.equal(await page.locator('#aProject').inputValue(),'');assert.equal(await page.locator('#aGroup').inputValue(),'');
  assert.equal(await page.locator('#aGroup').evaluate(el=>el.getBoundingClientRect().right<=innerWidth),true);
  await page.getByRole('dialog',{name:'同名歌曲核对'}).waitFor();
  await page.evaluate(()=>bindImportReviews());
  const banner=page.locator('.import-review-notice');
  assert.equal(await banner.count(),1);
  assert.equal(await banner.evaluate(el=>getComputedStyle(el).transform),'none');
  assert.equal(await banner.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),true);
  assert.equal(await banner.locator('span').evaluate(el=>el.getBoundingClientRect().left>=0),true);
  assert.notEqual(await banner.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(36, 38, 43)');
  await page.evaluate(()=>showEditNotice('测试临时提示'));
  assert.equal(await banner.count(),1,'Temporary messages must preserve the review banner');
  assert.equal(await page.evaluate(()=>tracks.length),2);
  assert.equal(await page.evaluate(()=>versions.at(-1).tagIds.length),2);
  assert.ok((await page.getByRole('dialog').innerText()).includes('日高愛'));
  await page.mouse.move(0,0);
  await page.evaluate(()=>window.NicokaraSkin.set('blue'));
  await page.screenshot({path:`outputs/import-review-blue-${width}.png`});
  await page.evaluate(()=>window.NicokaraSkin.set('pink'));
  await page.screenshot({path:`outputs/import-review-${width}.png`});
  await page.getByRole('button',{name:'合并到这首',exact:true}).click();
  await page.waitForFunction(()=>tracks.length===1);
  assert.equal(await page.evaluate(()=>versions.length),2);
  assert.equal(await page.evaluate(()=>versions.every(v=>v.trackId==='old')),true);
  assert.equal(await page.evaluate(()=>tracks[0].additionalIds.length),1);
  assert.ok(await page.evaluate(()=>tracks[0].tagIds.includes('project-existing')&&tracks[0].tagIds.includes('group-existing')));
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('#aTitle').fill('ALIVE');await page.locator('#aPerformer').fill('Another');await page.locator('#bilibiliSearchButton').click();
  await page.getByRole('button',{name:'保留为不同歌曲'}).click();
  await page.waitForFunction(()=>tracks.some(t=>t.importReview?.status==='separate'));
  assert.equal(await page.evaluate(()=>tracks.length),2);
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('#aTitle').fill('无歌手测试');await page.locator('#aPerformer').fill('');await page.locator('#bilibiliSearchButton').click();
  const optional=await page.evaluate(()=>{const t=tracks.find(t=>t.title==='无歌手测试'),v=versions.find(v=>v.trackId===t.id);return {name:v.displayName,ids:v.tagIds,singer:singerDisplay([v]).full,html:card({track:t,versions:[{version:v,videos:[]}]})};});
  assert.equal(optional.name,'');assert.ok(optional.ids.includes('performer-unadded'));assert.equal(optional.singer,'');assert.ok(!optional.html.includes('track-performers-inline'));assert.equal(await page.evaluate(()=>tags.find(t=>t.id==='performer-unadded').name),'未添加');
  await page.locator('[data-entry-mode="batch"]').click();
  const template=await page.locator('a[download="nicokara-import-template.csv"]').getAttribute('href');
  assert.equal(decodeURIComponent(template.split(',').slice(1).join(',')),'\uFEFF歌曲名称,歌手/乐队,企划,组合\r\n');
  await page.locator('#batchCsvFile').setInputFiles({name:'songs.csv',mimeType:'text/csv',buffer:Buffer.from('歌曲名称,歌手/乐队,企划,组合\n批量标签测试,,测试企划,测试组合\n批量空标签,,,')});
  await page.locator('#batchCsvImport').click();
  await page.waitForFunction(()=>tracks.some(t=>t.title==='批量空标签'));
  assert.ok(await page.evaluate(()=>{const t=tracks.find(t=>t.title==='批量标签测试');return t.tagIds.includes('project-existing')&&t.tagIds.includes('group-existing');}));
  assert.equal(await page.evaluate(()=>tracks.find(t=>t.title==='批量空标签').tagIds.some(id=>['企划','系列与组合','シリーズ'].includes(tag(id)?.category))),false);
  assert.equal(errors.length,0,errors.join('\n'));await page.close();
 }
 console.log('Desktop/mobile: same-title prompt, manual merge and separate choice verified.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
