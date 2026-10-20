import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import '../../src/app/ktv/ktv-title.js';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const chosen=library.videos.find(v=>v.url.includes('?p=3'));
const version=library.versions.find(v=>v.id===chosen.songVersionId);
library.tracks=library.tracks.filter(t=>t.id===version.trackId);
library.versions=[version];library.videos=[chosen,{...chosen,id:'ktv-other-part',title:'Batch Off Vocal P1',url:chosen.url.replace('?p=3','?p=1'),tagIds:['off']}];
const uuid='d100892b-055b-469a-b370-10e14e514fde';
const submissions=[];
let uncertain=true;
let failBatchOnce=true;
const batches=new Map();let batchPosts=0;
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const send=(body,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
  if(url.pathname==='/api/library')return send({data:library,version:'2026-10-10T12:00:00Z'});
  if(url.pathname==='/api/users/session')return send({message:'Login required'},401);
  if(url.pathname==='/api/resource-jobs')return send(null);
  if(url.pathname==='/api/ktv/room')return send({roomId:url.searchParams.get('roomId'),uuid,queuedCount:0});
  if(url.pathname==='/api/ktv/batches'){
    if(req.method==='GET')return send(batches.get(url.searchParams.get('id'))||{message:'Missing'},batches.has(url.searchParams.get('id'))?200:404);
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks));batchPosts++;
    if(batches.has(input.id))return send(batches.get(input.id),202);
    const job={id:input.id,status:'queued',total:input.items.length,completed:0,succeeded:0,failed:0,results:[]};batches.set(input.id,job);
    input.items.forEach((item,index)=>setTimeout(()=>{
      submissions.push(item);const success=!(item.song.url.includes('?p=1')&&failBatchOnce);
      if(!success)failBatchOnce=false;
      job.results.push({index,success,songId:item.song.id});job.completed++;job[success?'succeeded':'failed']++;
      job.status=job.completed===job.total?'completed':'running';
    },1500*(index+1)));
    return send(job,202);
  }
  if(url.pathname==='/api/ktv/song'){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks));submissions.push(input);
    if(uncertain){uncertain=false;return send({message:'结果尚未确认，请点击重试',code:'KTV_UNCERTAIN'},502);}
    if(input.song.url.includes('?p=1') && failBatchOnce){failBatchOnce=false;return send({message:'结果尚未确认',code:'KTV_UNCERTAIN'},502);}
    return send({success:true,song:input.song});
  }
  if(url.pathname==='/src/cloud-config.js'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end("window.NICOKARA_CLOUD_CONFIG={provider:'ecs',apiBase:''};");}
  const target=path.resolve('dist','.'+url.pathname+(url.pathname==='/'?'index.html':''));
  if(!target.startsWith(path.resolve('dist')+path.sep)){res.writeHead(403);return res.end();}
  try{const data=await fs.readFile(target);res.writeHead(200,{'Content-Type':({'.js':'application/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(target)]||'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try{
  const testContext=await browser.newContext();const page=await testContext.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(()=>document.querySelector('.sync-status')?.dataset.state!=='connecting');
  assert.equal(await page.locator('[data-ktv-video]').count(),0);
  assert.equal(await page.locator('[data-copy-resource]').count(),1);
  const actionOrder=()=>page.locator('.track-actions').first().evaluate(el=>[...el.querySelectorAll('button')].map(button=>button.hasAttribute('data-copy-resource')||button.hasAttribute('data-ktv-video')?'request':button.hasAttribute('data-fav')?'favorite':button.hasAttribute('data-toggle-resources')?'expand':'other'));
  assert.deepEqual(await actionOrder(),['request','favorite','expand']);
  await page.locator('[data-ktv-room]').click();
  await page.locator('input[name="ktvRoom"]').fill('https://ktv.starfreedomx.top/room?roomId=0d000721');
  assert.equal(await page.locator('input[name="ktvUsername"]').inputValue(),'');
  await page.locator('.auth-dialog [type="submit"]').click();
  assert.equal(submissions.length,0);
  await page.locator('input[name="ktvUsername"]').fill('测试用户');
  await page.locator('.auth-dialog [type="submit"]').click();
  await page.locator('[data-ktv-room]').filter({hasText:'已连接'}).waitFor();
  assert.deepEqual(await actionOrder(),['request','favorite','expand']);
  await page.locator('[data-ktv-room]').click();
  const roomLink=page.locator('.ktv-room-link');
  assert.equal(await roomLink.getAttribute('target'),'_blank');
  await page.context().route('https://ktv.starfreedomx.top/room?roomId=*',route=>route.fulfill({contentType:'text/html',body:'<title>Mock room</title>'}));
  const popupPromise=page.waitForEvent('popup');
  await roomLink.click();
  const roomPopup=await popupPromise;
  await roomPopup.waitForURL('https://ktv.starfreedomx.top/room?roomId=0d000721');
  assert.equal(await roomPopup.evaluate(()=>window.opener),null);
  assert.equal(roomPopup.url(),'https://ktv.starfreedomx.top/room?roomId=0d000721');
  await roomPopup.close();
  const libraryUrl=page.url();
  await page.evaluate(()=>{window.originalRoomOpen=window.open;window.open=()=>null;});
  await roomLink.click();
  assert.equal(page.url(),libraryUrl);
  assert.match(await page.locator('.auth-error').innerText(),/新标签页/);
  await page.evaluate(()=>{window.open=window.originalRoomOpen;delete window.originalRoomOpen;});
  await page.locator('[data-auth-close]').click();
  await page.locator('[data-ktv-video]').first().click();
  await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('结果尚未确认'));
  assert.equal(submissions.length,1);assert.equal(submissions[0].song.url,chosen.url);assert.equal(submissions[0].uuid,uuid);assert.equal(submissions[0].song.addedBy,'测试用户');
  assert.equal(submissions[0].song.title,globalThis.AtlasKtvTitle.normalize(chosen.title));
  await page.reload();
  await page.locator('[data-ktv-room]').filter({hasText:'已连接'}).waitFor();
  await page.locator('[data-ktv-video]').first().click();
  await page.waitForFunction(()=>document.querySelector('.ktv-toast')?.textContent.includes('已加入房间'));
  const toastStyle=await page.locator('.ktv-toast').evaluate(el=>({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color,opacity:getComputedStyle(el).opacity}));
  assert.deepEqual(toastStyle,{background:'rgb(36, 38, 43)',color:'rgb(255, 255, 255)',opacity:'1'});
  await fs.mkdir('outputs/ktv-integration',{recursive:true});
  await page.screenshot({path:'outputs/ktv-integration/mobile-request-toast.png'});
  assert.equal(await page.locator('.ktv-status').isVisible(),false);
  await page.locator('.ktv-toast').waitFor({state:'detached',timeout:3000});
  assert.equal(submissions.length,2);assert.equal(submissions[0].song.id,submissions[1].song.id);assert.equal(submissions[0].requestId,submissions[1].requestId);
  assert.equal(await page.locator('[data-ktv-mine]').count(),0);
  await page.locator('[data-toggle-resources]').first().click();
  assert.equal(await page.locator('[data-copy-resource], [data-copy-video]').count(),0);
  assert.equal(await page.locator('.video-row [data-ktv-video]').count(),2);
  assert.equal(await page.locator('[data-ktv-video] svg').count(),3);
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:900});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Overflow at ${width}`);
    const box=await page.locator('.video-row [data-ktv-video]').first().boundingBox();assert(box&&box.width>=30);
    await fs.mkdir('outputs/ktv-integration',{recursive:true});
    await page.screenshot({path:`outputs/ktv-integration/ui-${width}.png`,fullPage:true});
  }
  await page.locator('[data-ktv-room]').click();
  assert.equal(await page.locator('input[name="ktvUsername"]').inputValue(),'测试用户');
  await page.locator('[data-ktv-disconnect]').click();
  assert.equal(await page.locator('[data-ktv-room]').innerText(),'连接');
  assert.equal(await page.locator('[data-ktv-video]').count(),0);
  assert.equal(await page.locator('[data-copy-resource]').count(),1);
  assert.equal(await page.locator('[data-copy-video]').count(),2);
  await page.evaluate(()=>{currentUser='LoggedUser';});
  await page.locator('[data-ktv-room]').click();
  assert.equal(await page.locator('input[name="ktvUsername"]').inputValue(),'LoggedUser');
  await page.locator('input[name="ktvUsername"]').fill('CustomUser');
  await page.locator('input[name="ktvRoom"]').fill('0d000721');
  await page.locator('.auth-dialog [type="submit"]').click();
  await page.locator('[data-ktv-room]').filter({hasText:'已连接'}).waitFor();
  await page.locator('.batch-mode-button').click();
  assert.equal(await page.locator('.ktv-status').isVisible(),false);
  assert.equal(await page.locator('[data-ktv-video]').count(),0);
  await page.locator('label.batch-track-choice').filter({has:page.locator('[data-batch-track]')}).click();
  for(const label of await page.locator('label.batch-resource-choice').all()) await label.click();
  for(const skin of ['pink','blue']) for(const width of [320,1440]) {
    await page.evaluate(value=>document.documentElement.dataset.skin=value,skin);
    await page.setViewportSize({width,height:900});
    const flush=await page.locator('.batch-resource-selected').first().evaluate(row=>{
      const outer=row.parentElement.getBoundingClientRect(), inner=row.getBoundingClientRect();
      return Math.abs(outer.left-inner.left)<1 && Math.abs(outer.right-inner.right)<1;
    });
    assert(flush,`Selected background must fill edges: ${skin} ${width}`);
    await page.screenshot({path:`outputs/ktv-integration/batch-${skin}-${width}.png`,fullPage:true});
  }
  const before=submissions.length;
  await page.locator('[data-ktv-batch]').click();
  await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('批量点歌完成'));
  assert.equal(submissions.length-before,2);
  assert(submissions.slice(before).every(item=>item.song.addedBy==='CustomUser'));
  assert.equal(await page.locator('[data-batch-track]:checked').count(),0);
  assert.equal(await page.locator('[data-batch-video]:checked').count(),1);
  const failed=submissions.at(-1);
  await page.locator('[data-ktv-batch]').click();
  await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('批量点歌完成') && document.querySelector('.ktv-status')?.textContent.includes('失败 0'));
  assert.equal(submissions.at(-1).song.id,failed.song.id);
  assert.equal(await page.locator('[data-batch-video]:checked').count(),0);
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900});
    const fallback=await page.evaluate(()=>{
      batchMode=false;
      if(!tags.some(t=>t.id==='resource-unavailable'))tags.push({id:'resource-unavailable',name:'资源不可用',scope:'video'});
      videos[0].tagIds=['on','resource-unavailable'];videos[0].available=true;videos[0].priority=9999;
      videos[1].tagIds=['off'];videos[1].available=true;videos[1].priority=1;
      expandedVideos=[tracks[0].id];rebuildIndexes();render();
      batchSelectedTrackIds.add(tracks[0].id);batchSelectedVideoIds.add(videos[0].id);
      return {id:videos[1].id,url:videos[1].url,batch:AtlasKtv.batchChoices(filter()).map(i=>i.video.id)};
    });
    assert.equal(await page.locator('.song-play-link').getAttribute('href'),fallback.url);
    assert.equal(await page.locator('.track-actions [data-ktv-video]').getAttribute('data-ktv-video'),fallback.id);
    assert.deepEqual(fallback.batch,[fallback.id]);
    const invalid=page.locator('.resource-unavailable .video-edit-link');
    assert.equal(await invalid.getAttribute('href'),null);
    assert.equal(await page.locator('.resource-unavailable [data-ktv-video]').count(),0);
    const libraryUrl=page.url();await invalid.click({force:true});assert.equal(page.url(),libraryUrl);
    await page.evaluate(()=>{videos[1].available=false;render();});
    assert.equal(await page.locator('.song-play-link').count(),0);
    assert.equal(await page.locator('[data-ktv-video]').count(),0);
    assert.equal(await page.evaluate(()=>AtlasKtv.batchChoices(filter()).length),0);
  }
  assert.deepEqual(errors,[]);
  // The browser sends one batch, then disappears while the mock server continues.
  const priorPosts=batchPosts,priorSongs=submissions.length;
  failBatchOnce=true;
  await page.evaluate(()=>{
    videos.forEach(v=>{v.available=true;v.tagIds=['off'];});
    batchSelectedTrackIds.clear();batchSelectedVideoIds.clear();videos.forEach(v=>batchSelectedVideoIds.add(v.id));
    rebuildIndexes();void AtlasKtv.batchAdd(filter());
  });
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('nicokara-ktv-batch'))?.accepted===true);
  await page.evaluate(()=>localStorage.removeItem('nicokara-ktv-pending'));
  const site=page.url(),context=page.context();await page.close();
  await new Promise(resolve=>setTimeout(resolve,3500));
  assert.equal(batchPosts-priorPosts,1);assert.equal(submissions.length-priorSongs,2);
  const reopened=await context.newPage();await reopened.goto(site);
  await reopened.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('批量点歌完成'));
  assert.equal(batchPosts-priorPosts,1);
  const preserved=await reopened.evaluate(()=>JSON.parse(localStorage.getItem('nicokara-ktv-pending')));
  assert.equal(preserved.length,1);assert.equal(preserved[0][1].song.id,submissions.at(-1).song.id);
  console.log('KTV browser: connect from song button, P3 resource, persistent room, safe retry across reload, replaced copy controls, 320/390/1440 layout, disconnect passed.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
