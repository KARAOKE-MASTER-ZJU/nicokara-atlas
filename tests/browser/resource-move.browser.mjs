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
 for(const width of [1440,1000,701,390,320]){
  const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/api/**',route=>route.fulfill({json:null}));await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{
   currentUser='Test';tags.splice(0,tags.length,{id:'on',name:'On Vocal',scope:'video'});tracks.splice(0,tracks.length,{id:'a',title:'原歌曲',aliases:[],tagIds:[]},{id:'b',title:'目标歌曲',aliases:['查找别名'],tagIds:[]},{id:'c',title:'无原唱歌曲',aliases:[],tagIds:[]});versions.splice(0,versions.length,{id:'va',trackId:'a',displayName:'歌手 A',tagIds:[]},{id:'vb',trackId:'b',displayName:'歌手 B',tagIds:[]},{id:'vb2',trackId:'b',displayName:'歌手 C',tagIds:[]});videos.splice(0,videos.length,{id:'r',songVersionId:'va',title:'要移动的视频',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2',tagIds:['on'],note:'保留备注'},{id:'sibling',songVersionId:'va',title:'不移动的资源',url:'https://www.bilibili.com/video/BV1qs411Z7KX/',tagIds:[]});favorites=['r'];page='library';editMode=true;newCustomTagIds=[];editSnapshot=JSON.stringify({tags,tracks,versions,videos,favorites});rebuildIndexes();expandedVideos=['a','b','c'];render();
   saveVersionBackup=async()=>{};libraryStorage={setItem(key,value){if(key==='nicokara-library')window.__savedLibrary=JSON.parse(value);},getItem(){return null;},flush:async()=>{}};librarySync={markDirty(){}};
  });
  const moveBox=await page.locator('[data-move-video="r"]').boundingBox(),deleteBox=await page.locator('[data-delete-video="r"]').boundingBox();
  assert(moveBox.width>=24&&moveBox.height>=24);
  assert(deleteBox.x>=moveBox.x+moveBox.width);
  assert(Math.abs(moveBox.y+moveBox.height/2-deleteBox.y-deleteBox.height/2)<2);
  const assertLabelsClear=async()=>{
   const actions=await page.locator('[data-move-video="r"]').boundingBox();
   for(const label of await page.locator('[data-resource-id="r"] .edit-video-tags .mini-tag').all()){
    const box=await label.boundingBox();assert(box.x+box.width<=actions.x-8,`Label overlaps actions at ${width}px`);
   }
  };
  await assertLabelsClear();
  await page.evaluate(()=>{for(let i=0;i<4;i++){const id='long-label-'+i;tags.push({id,name:'很长的自定义资源标签 Long Resource Label '+i,scope:'video'});videos.find(v=>v.id==='r').tagIds.push(id);}rebuildIndexes();render();});
  await assertLabelsClear();
  await page.screenshot({path:`outputs/resource-move-compact-${width}.png`,fullPage:true});
  await page.locator('[data-move-video="r"]').click();await page.locator('#resource-move-search').fill('查找别名');assert.equal(await page.locator('#resource-move-track option').count(),2);await page.locator('#resource-move-track').selectOption('b');assert.equal(await page.locator('#resource-move-version').inputValue(),'');await page.locator('#resource-move-version').selectOption('vb2');
  await page.screenshot({path:`outputs/resource-move-${width}.png`,fullPage:true});await page.locator('[data-resource-move-form] button[type=submit]').click();assert.equal(await page.evaluate(()=>videos.find(v=>v.id==='r').songVersionId),'vb2');assert.equal(await page.evaluate(()=>window.__savedLibrary),undefined);
  await page.locator('[data-undo-edit]').click();assert.equal(await page.evaluate(()=>videos.find(v=>v.id==='r').songVersionId),'va');
  await page.locator('[data-move-video="r"]').click();await page.locator('#resource-move-track').selectOption('c');await page.locator('[data-resource-move-form] button[type=submit]').click();assert.equal(await page.evaluate(()=>versions.find(v=>v.id===videos.find(v=>v.id==='r').songVersionId).trackId),'c');
  await page.locator('[data-cancel-edit]').click();assert.equal(await page.evaluate(()=>videos.find(v=>v.id==='r').songVersionId),'va');assert.equal(await page.evaluate(()=>versions.length),3);
  await page.evaluate(()=>{editMode=true;newCustomTagIds=[];editSnapshot=JSON.stringify({tags,tracks,versions,videos,favorites});render();});await page.locator('[data-move-video="r"]').click();await page.locator('#resource-move-track').selectOption('b');await page.locator('#resource-move-version').selectOption('vb');await page.locator('[data-resource-move-form] button[type=submit]').click();await page.locator('[data-save-edit]').click();await page.waitForFunction(()=>window.__savedLibrary);
  assert.equal(await page.evaluate(()=>window.__savedLibrary.videos.find(v=>v.id==='r').songVersionId),'vb');assert.deepEqual(await page.evaluate(()=>favorites),['r']);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('Resource move desktop/mobile: target selection, undo, cancellation and explicit save passed.');
}finally{await browser.close();server.close();}
