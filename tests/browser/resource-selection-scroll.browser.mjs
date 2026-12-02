import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const root=path.resolve('dist');
const server=http.createServer(async(req,res)=>{try{const file=path.resolve(root,'.'+(req.url==='/'?'/index.html':req.url.split('?')[0]));if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]||'text/plain');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL});
try{
 for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:900}});
  await page.route('**/api/**',route=>route.fulfill({json:null}));
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{currentUser='Scroll regression';tracks.splice(0,tracks.length,...Array.from({length:60},(_,i)=>({id:'scroll-'+i,title:'Scroll song '+String(i).padStart(2,'0'),tagIds:[]})));versions.splice(0);videos.splice(0);tags.splice(0);rebuildIndexes();page='resource-search';scheduledTasks=[{id:'test',kind:'metadata',name:'BanG Dream! 歌曲数据库同步',config:{source:'bandori',cadence:'weekly',weekday:1,time:'00:00'},enabled:true}];scheduleLoaded=true;render();});
  assert.equal(await page.locator('.schedule-card-heading small').count(),0);
  const list=page.locator('.resource-song-list');await list.scrollIntoViewIfNeeded();
  const before=await page.evaluate(()=>{const list=document.querySelector('.resource-song-list');list.scrollTop=420;document.querySelectorAll('[data-resource-track]')[12].focus({preventScroll:true});return {top:list.scrollTop,y:scrollY,id:document.activeElement.dataset.resourceTrack};});
  assert(before.top>0);
  for(const checked of [true,false]){
   await page.keyboard.press('Space');
   const after=await page.evaluate(()=>({top:document.querySelector('.resource-song-list').scrollTop,y:scrollY,id:document.activeElement.dataset.resourceTrack,checked:document.activeElement.checked,count:resourceSearchSelection.size}));
   assert.equal(after.top,before.top);assert.equal(after.y,before.y);assert.equal(after.id,before.id);assert.equal(after.checked,checked);assert.equal(after.count,checked?1:0);
  }
  await page.locator('[data-resource-select-all]').click();assert.equal(await list.evaluate(el=>el.scrollTop),before.top);
  await page.locator('[data-resource-clear]').click();assert.equal(await list.evaluate(el=>el.scrollTop),before.top);
  await page.locator('[data-resource-page="2"]').click();assert.equal(await list.evaluate(el=>el.scrollTop),0);
  await page.close();console.log(`Resource selection scroll and focus preserved at ${width}px`);
 }
}finally{await browser.close();await new Promise(r=>server.close(r));}
