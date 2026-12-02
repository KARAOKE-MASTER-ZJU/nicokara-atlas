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
 const page=await browser.newPage({viewport:{width:390,height:900}}),submissions=[];
 let failure='KTV_RESOURCE_INVALID',preferences={};
 await page.route('**/src/cloud-config.js*',route=>route.fulfill({contentType:'application/javascript',body:"window.NICOKARA_CLOUD_CONFIG={provider:'ecs'};"}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.pathname==='/api/resource-preferences'){
   if(req.method()==='POST'){const input=req.postDataJSON();if(input.videoId===null)delete preferences[input.trackId];else preferences[input.trackId]=input.videoId;return route.fulfill({json:input});}
   return route.fulfill({json:preferences});
  }
  if(url.pathname==='/api/ktv/song'){
   const input=req.postDataJSON();submissions.push(input);
   if(failure&&input.song.url.includes('BV1qs411Z7KX'))return route.fulfill({status:failure==='KTV_UNCERTAIN'?502:409,json:{code:failure,message:failure}});
   return route.fulfill({json:{success:true,song:input.song}});
  }
  return route.fulfill({json:null});
 });
 await page.goto('http://127.0.0.1:'+server.address().port,{waitUntil:'networkidle'});
 await page.evaluate(async()=>{
  currentUser='Test';tags.splice(0,tags.length,{id:'on',name:'On Vocal',scope:'video'},{id:'off',name:'Off Vocal',scope:'video'});
  tracks.splice(0,tracks.length,{id:'a',title:'偏好测试歌曲',tagIds:[]});versions.splice(0,versions.length,{id:'va',trackId:'a',displayName:'原唱',tagIds:[]});
  videos.splice(0,videos.length,{id:'on',songVersionId:'va',title:'默认 On Vocal',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/',tagIds:['on']},{id:'off',songVersionId:'va',title:'偏好 Off Vocal',url:'https://www.bilibili.com/video/BV1qs411Z7KX/',tagIds:['off']});
  page='library';editMode=false;rebuildIndexes();expandedVideos=['a'];await loadResourcePreferences();render();
 });
 assert((await page.locator('[data-copy-resource]').getAttribute('data-copy-resource')).includes('BV1fpv6BaEHD'));
 await page.locator('[data-toggle-resources="a"]').click();await page.locator('[data-toggle-resources="a"]').click();
 await page.locator('[data-prefer-resource="off"]').click();await page.waitForFunction(()=>preferredResourceId('a')==='off');
 assert.equal(preferences.a,'off');assert((await page.locator('[data-copy-resource]').getAttribute('data-copy-resource')).includes('BV1qs411Z7KX'));
 assert.equal(await page.locator('[data-prefer-resource="off"]').getAttribute('aria-pressed'),'true');
 for(const skin of ['pink','blue'])for(const width of [1440,701,390,320]){
  await page.setViewportSize({width,height:900});await page.evaluate(skin=>window.NicokaraSkin.set(skin),skin);
  const row=page.locator('[data-resource-id="off"]'),vocal=await row.locator('.video-vocal-tags').boundingBox(),star=await row.locator('.resource-preference').boundingBox(),copy=await row.locator('.video-copy').boundingBox();
  if(width>760)assert(star.x>=vocal.x+vocal.width);
  else assert(star.y>=vocal.y+vocal.height);
  assert(copy.x>=star.x+star.width);
  assert(Math.abs(star.y+star.height/2-copy.y-copy.height/2)<2);
  assert.equal(await row.locator('.resource-preference').innerText(),'');assert.equal(await row.locator('.resource-preference svg').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:`outputs/resource-star-${skin}-${width}.png`,fullPage:true});
 }
 await page.screenshot({path:'outputs/resource-preference-mobile.png',fullPage:true});
 await page.evaluate(async()=>{resourcePreferences.values={};await loadResourcePreferences();render();});
 assert((await page.locator('[data-copy-resource]').getAttribute('data-copy-resource')).includes('BV1qs411Z7KX'));
 await page.locator('[data-prefer-resource="off"]').click();await page.waitForFunction(()=>!preferredResourceId('a'));
 assert.equal(preferences.a,undefined);
 await page.locator('[data-prefer-resource="off"]').click();await page.waitForFunction(()=>preferredResourceId('a')==='off');
 await page.evaluate(()=>{currentUser='Other';render();});assert((await page.locator('[data-copy-resource]').getAttribute('data-copy-resource')).includes('BV1fpv6BaEHD'));
 await page.evaluate(()=>{currentUser='Test';videos.find(v=>v.id==='off').available=false;render();});assert((await page.locator('[data-copy-resource]').getAttribute('data-copy-resource')).includes('BV1fpv6BaEHD'));
 await page.evaluate(()=>{videos.find(v=>v.id==='off').available=true;localStorage.setItem('nicokara-ktv-room',JSON.stringify({roomId:'test',uuid:'d100892b-055b-469a-b370-10e14e514fde',username:'Test'}));});
 // Recreate the browser to restore a connected room through the normal startup path.
 const setup=await page.evaluate(()=>({tracks,versions,videos,tags}));
 await page.reload({waitUntil:'networkidle'});
 await page.evaluate(async data=>{currentUser='Test';for(const [key,target] of [['tracks',tracks],['versions',versions],['videos',videos],['tags',tags]])target.splice(0,target.length,...data[key]);page='library';expandedVideos=['a'];rebuildIndexes();await loadResourcePreferences();render();},setup);
 failure='KTV_UNCERTAIN';await page.locator('[data-ktv-track="a"]').click();await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent==='KTV_UNCERTAIN');
 assert.equal(submissions.length,1);const requestId=submissions[0].requestId;
 failure='KTV_RESOURCE_INVALID';await page.locator('[data-ktv-track="a"]').click();await page.locator('[data-ktv-skip-check]').waitFor();await page.getByRole('button',{name:'取消，保留检查'}).click();await page.waitForFunction(()=>rejectedSongResources.has('off'));await page.waitForTimeout(150);
 assert.equal(submissions.length,3);assert.equal(submissions[1].requestId,requestId);assert(submissions[2].song.url.includes('BV1fpv6BaEHD'));
 assert.equal(await page.evaluate(()=>preferredResourceId('a')),'off');assert.equal(setup.tracks.length,1);
 console.log('Resource preferences: account persistence/isolation, unavailable fallback, uncertain retry identity and definitive-invalid fallback passed.');
}finally{await browser.close();server.close();}
