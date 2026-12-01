import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const root=path.resolve('dist');
const server=http.createServer(async(req,res)=>{try{const file=path.resolve(root,'.'+(req.url==='/'?'/index.html':req.url.split('?')[0]));if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]||'text/plain');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
try{
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>route.fulfill({json:null}));await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{
   currentUser='Test';tags.splice(0,tags.length);tracks.splice(0,tracks.length,{id:'a',title:'歌曲 A',aliases:[],tagIds:[]},{id:'b',title:'歌曲 B',aliases:[],tagIds:[]});versions.splice(0,versions.length,{id:'v1',trackId:'a',displayName:'歌手 A',tagIds:[]},{id:'v2',trackId:'a',displayName:'歌手 B',tagIds:[]});videos.splice(0,videos.length);rebuildIndexes();page='resource-search';scheduleLoaded=true;render();pollResourceSearch=async()=>{};cloud.startManualResourceImport=async input=>{window.__manualInput=input;return {id:'test-job'};};
  });
  const button=page.locator('[data-task-manual-add]');assert(await button.isDisabled());
  await page.locator('[data-resource-track="a"]').check();assert(await button.isEnabled());
  await page.locator('[data-resource-track="b"]').check();assert(await button.isDisabled());await page.locator('[data-resource-track="b"]').uncheck();await button.click();
  assert.match(await page.locator('[data-manual-resource-form] h3').textContent(),/歌曲 A/);await page.locator('#manual-resource-version').selectOption('v2');
  await page.locator('#manual-resource-links').fill('https://www.bilibili.com/video/BV1fpv6BaEHD/\nhttps://www.bilibili.com/video/BV1qs411Z7KX/?p=2');
  await page.screenshot({path:`outputs/manual-resource-${width}.png`,fullPage:true});
  await page.locator('[data-manual-resource-form] button[type=submit]').click();await page.waitForFunction(()=>window.__manualInput);
  assert.deepEqual(await page.evaluate(()=>window.__manualInput),{trackId:'a',versionId:'v2',urls:['https://www.bilibili.com/video/BV1fpv6BaEHD/','https://www.bilibili.com/video/BV1qs411Z7KX/?p=2']});
  assert.match(await page.locator('[data-manual-resource-status]').textContent(),/已提交 2 个链接/);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('Manual resource desktop/mobile browser checks passed.');
}finally{await browser.close();server.close();}
