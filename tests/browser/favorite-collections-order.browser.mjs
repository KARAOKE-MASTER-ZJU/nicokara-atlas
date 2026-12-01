import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {favoriteCollectionSchema,listFavoriteCollections,changeFavoriteCollections,setDefaultFavorites} from '../../server/accounts/favorite-collections.mjs';
import {createKtvClient} from '../../server/ktv/ktv.mjs';
import {ktvBatchSchema,createKtvBatch,readKtvBatch,resumeKtvBatch,runKtvBatchStep} from '../../server/ktv/ktv-batches.mjs';

// Explicit in-memory PostgreSQL module; this scenario never connects to a real DB.
assert(process.env.ATLAS_PGLITE_MODULE,'Set ATLAS_PGLITE_MODULE to a locally installed PGlite entry point');
const {PGlite}=await import(pathToFileURL(process.env.ATLAS_PGLITE_MODULE).href),db=new PGlite();
const query=(sql,args)=>args?db.query(sql,args):db.exec(sql).then(results=>results[0]||{rows:[]});
const pool={query,connect:async()=>({query,release(){}})},owner='11111111-1111-4111-8111-111111111111',uuid='22222222-2222-4222-8222-222222222222';
await db.exec('CREATE TABLE profiles(id uuid PRIMARY KEY);CREATE TABLE user_favorites(profile_id uuid,item_id text,created_at timestamptz DEFAULT now(),PRIMARY KEY(profile_id,item_id));');
await db.exec(favoriteCollectionSchema);await db.exec(ktvBatchSchema);
await query('INSERT INTO profiles VALUES($1)',[owner]);
await query("INSERT INTO user_favorites(profile_id,item_id,created_at) VALUES($1,'track-a','2020-01-01'),($1,'track-b','2020-01-02')",[owner]);
const library={tags:[{id:'on',name:'On Vocal',scope:'video'}],tracks:[],versions:[],videos:[]};
for(const [index,id] of ['a','b','c','d'].entries()){
 library.tracks.push({id:'track-'+id,title:'测试歌曲 '+id.toUpperCase(),tagIds:[],aliases:[]});
 library.versions.push({id:'version-'+id,trackId:'track-'+id,displayName:'歌手',tagIds:[]});
 library.videos.push({id:'video-'+id,songVersionId:'version-'+id,title:'测试歌曲 '+id.toUpperCase(),url:'https://www.bilibili.com/video/BV1GyKm6gE5M/?p='+(index+1),platform:'Bilibili',tagIds:['on'],available:true});
}
let failure=null,inFlight=0,peak=0,failReorderOnce=false;
const attempts=[],added=[];
const ktv={...createKtvClient(),add:async input=>{
 attempts.push(structuredClone(input));inFlight++;peak=Math.max(peak,inFlight);
 try{
  await new Promise(resolve=>setTimeout(resolve,input.song.url.includes('p=4')?100:5));
  if(failure&&input.skipResourceCheck!==true)throw Object.assign(Error('无法确认资源有效性'),{code:failure,status:409});
  if(!added.some(song=>song.id===input.song.id))added.push(input.song);
  return {success:true,song:input.song};
 }finally{inFlight--;}
}};
let work=Promise.resolve();
const serial=operation=>{const next=work.then(operation);work=next.catch(()=>{});return next;};
let tickBusy=false;
const timer=setInterval(()=>{if(tickBusy)return;tickBusy=true;void serial(()=>runKtvBatchStep(pool,{ktv})).finally(()=>{tickBusy=false;});},100);
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://localhost');
  const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  if(url.pathname==='/api/library')return send({data:library,version:'2026-10-25T00:00:00Z'});
  if(url.pathname==='/api/users/session')return send({username:'Test'});
  if(url.pathname==='/api/favorites'&&req.method==='GET')return send((await query('SELECT item_id FROM user_favorites WHERE profile_id=$1 ORDER BY created_at,item_id',[owner])).rows.map(row=>row.item_id));
  if(url.pathname==='/api/resource-preferences')return send({});
  if(['/api/resource-jobs','/api/resource-checks','/api/vocal-jobs'].includes(url.pathname))return send(null);
  if(url.pathname==='/api/ktv/room')return send({roomId:url.searchParams.get('roomId'),uuid});
  let input;
  if(req.method==='POST'){const chunks=[];for await(const chunk of req)chunks.push(chunk);input=JSON.parse(Buffer.concat(chunks));}
  if(url.pathname==='/api/favorites')return send(await serial(()=>setDefaultFavorites(pool,owner,[input.itemId],input.enabled)));
  if(url.pathname==='/api/favorites/batch')return send(await serial(()=>setDefaultFavorites(pool,owner,input.itemIds,input.enabled)));
  if(url.pathname==='/api/favorite-collections'){
   if(input?.action==='reorder'&&failReorderOnce){failReorderOnce=false;return send({message:'模拟网络失败，请重试'},503);}
   return send(await serial(()=>input?changeFavoriteCollections(pool,owner,input):listFavoriteCollections(pool,owner)));
  }
  if(url.pathname==='/api/ktv/song')return send(await ktv.add(input));
  if(url.pathname==='/api/ktv/batches')return send(await serial(()=>input?(input.action==='resume'?resumeKtvBatch(pool,input):createKtvBatch(pool,input,ktv)):readKtvBatch(pool,url.searchParams.get('id'))));
  if(url.pathname==='/src/cloud-config.js'){res.setHeader('Content-Type','application/javascript');return res.end("window.NICOKARA_CLOUD_CONFIG={provider:'ecs'};");}
  if(url.pathname.startsWith('/api/'))return send(null);
  const root=path.resolve('dist'),file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
  res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[path.extname(file)]||'application/octet-stream');res.end(await fs.readFile(file));
 }catch(error){res.writeHead(error.status||500,{'Content-Type':'application/json'});res.end(JSON.stringify({message:error.message,code:error.code}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 const cardIds=()=>page.locator('.track-card').evaluateAll(cards=>cards.map(card=>card.dataset.trackId));
 const dragSong=async(id,target,{touch=false,after=false}={})=>{
  const handle=page.locator(`[data-favorite-drag="${id}"]`),destination=page.locator(`[data-track-id="${target}"]`);
  await handle.scrollIntoViewIfNeeded();await destination.scrollIntoViewIfNeeded();
  const from=await handle.boundingBox(),to=await destination.boundingBox(),x=from.x+from.width/2,y=from.y+from.height/2,end=to.y+(after?to.height-8:8);
  const reduced=await page.evaluate(()=>{
   window.dragHadSiblingMotion=false;window.dragSampling=true;
   const sample=()=>{if(!window.dragSampling)return;for(const card of document.querySelectorAll('.results-list > .track-card:not(.favorite-drag-source)'))if(Math.abs(new DOMMatrixReadOnly(getComputedStyle(card).transform).m42)>1)window.dragHadSiblingMotion=true;requestAnimationFrame(sample);};
   requestAnimationFrame(sample);return matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const assertPreview=async()=>{
   const preview=page.locator('.favorite-drag-preview');assert.equal(await preview.count(),1);assert.equal(await preview.getAttribute('aria-hidden'),'true');
   assert.equal(await page.locator('.favorite-drag-source').count(),1);
   assert(Math.abs(await preview.evaluate(element=>new DOMMatrixReadOnly(getComputedStyle(element).transform).m42))>5);
   assert.notEqual(await preview.evaluate(element=>getComputedStyle(element).boxShadow),'none');
   await fs.mkdir('outputs/favorite-order',{recursive:true});await page.screenshot({path:`outputs/favorite-order/drag-preview-${touch?'touch':'mouse'}.png`});
  };
  if(touch){
   const session=await page.context().newCDPSession(page);await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
   await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
   for(let step=1;step<=12;step++){await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+(end-y)*step/12}]});await page.waitForTimeout(20);}
   await page.waitForTimeout(80);await assertPreview();await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await session.detach();
  }else{await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,end,{steps:12});await page.waitForTimeout(100);await assertPreview();await page.mouse.up();}
  await page.locator('.favorite-drag-preview').waitFor({state:'detached',timeout:1500});assert.equal(await page.locator('.favorite-drag-source').count(),0);
  assert.equal(await page.evaluate(()=>{window.dragSampling=false;return window.dragHadSiblingMotion;}),!reduced);
 };
 const ready=()=>page.waitForFunction(()=>currentUser==='Test'&&favoriteCollectionOwner==='Test'&&tracks.length===4);
 await page.goto(`http://127.0.0.1:${server.address().port}/`);await ready();
 await page.locator('[data-page=favorites]').click();assert.deepEqual(await cardIds(),['track-a','track-b']);
 assert.match(await page.getByRole('tab',{name:/默认收藏夹/}).innerText(),/默认收藏夹/);
 await page.locator('[data-create-favorite-collection]').click();assert.equal(await page.locator('[name=collectionName]').getAttribute('placeholder'),null);await page.locator('[name=collectionName]').fill('练歌合集');await page.locator('.auth-dialog [type=submit]').click();
 await page.waitForFunction(()=>favoriteCollections.some(collection=>collection.name==='练歌合集'));
 const collectionId=await page.evaluate(()=>favoriteCollections.find(collection=>collection.name==='练歌合集').id);
 await page.locator('[data-page=library]').last().click();
 await page.locator('[data-fav=track-c]').click();
 assert.equal(await page.locator('.auth-overlay').count(),0);
 await page.waitForFunction(()=>favoriteCollections.find(collection=>collection.id==='default').itemIds.includes('track-c'));
 await page.locator('[data-page=favorites]').click();await page.locator('[data-favorite-collection=default]').click();
 for(const id of ['track-c','track-a']){
  await page.locator(`[data-fav="${id}"]`).click();
  await page.locator(`.auth-dialog [name=collection][value="${collectionId}"]`).check();
  await page.locator('.auth-dialog [type=submit]').click();await page.locator('.auth-overlay').waitFor({state:'detached'});
 }
 await page.locator('[data-page=favorites]').click();await page.locator(`[data-favorite-collection="${collectionId}"]`).click();
 assert.deepEqual(await cardIds(),['track-c','track-a']);
 assert.equal(await page.locator('[data-favorite-move],.favorite-song-tools,[data-favorite-drag]').count(),0);
 assert(await page.locator('.favorite-collection-actions [data-favorite-order-toggle]').isVisible());
 await page.locator('[data-favorite-order-toggle]').click();
 assert.equal(await page.locator('.favorite-order-notice,.favorite-collections p').count(),0);
 assert.equal(await page.locator('[data-favorite-order-status]').isVisible(),false);
 assert.equal(await page.locator('[data-favorite-order-number]').evaluateAll(inputs=>inputs.every(input=>input.value===''&&!input.hasAttribute('placeholder'))),true);
 assert.equal(await page.locator('.batch-mode-button').isDisabled(),true);
 await page.locator('[data-favorite-order-number=track-a]').fill('1');
 assert.deepEqual(await cardIds(),['track-a','track-c']);
 assert.equal(await page.locator('[data-favorite-order-number=track-a]').evaluate(input=>document.activeElement===input),true);
 await page.locator('[data-favorite-order-number=track-c]').fill('1');
 assert.equal(await page.locator('[data-favorite-order-toggle]').isDisabled(),true);
 assert.match(await page.locator('[data-favorite-order-status]').innerText(),/重复/);
 await page.locator('[data-favorite-order-number=track-c]').fill('');
 assert.equal(await page.locator('[data-favorite-order-toggle]').isDisabled(),false);
 failReorderOnce=true;await page.locator('[data-favorite-order-toggle]').click();
 await page.waitForFunction(()=>document.querySelector('[data-favorite-order-status]')?.textContent.includes('模拟网络失败'));
 assert.equal(await page.locator('[data-favorite-order-toggle]').isDisabled(),false);assert.equal(await page.locator('[data-favorite-order-number=track-a]').inputValue(),'1');
 await page.locator('[data-favorite-order-toggle]').click();await page.waitForFunction(()=>favoriteOrderState===null);
 await page.reload();await ready();await page.locator('[data-page=favorites]').click();
 assert.deepEqual(await cardIds(),['track-a','track-b','track-c']);
 await page.locator('[data-favorite-order-toggle]').click();await page.locator('[data-favorite-order-number=track-c]').fill('1');
 assert.deepEqual(await cardIds(),['track-c','track-a','track-b']);
 assert.equal(await page.locator('[data-favorite-order-number=track-a]').inputValue(),'');assert.equal(await page.locator('[data-favorite-order-number=track-b]').inputValue(),'');
 await page.locator('[data-favorite-order-cancel]').click();assert.deepEqual(await cardIds(),['track-a','track-b','track-c']);
 await page.locator('[data-favorite-order-toggle]').click();
 await page.getByRole('button',{name:'上移 测试歌曲 C'}).click();assert.deepEqual(await cardIds(),['track-a','track-c','track-b']);
 await page.getByRole('button',{name:'下移 测试歌曲 C'}).click();assert.deepEqual(await cardIds(),['track-a','track-b','track-c']);
 await dragSong('track-c','track-a',{touch:true});
 assert.deepEqual(await cardIds(),['track-c','track-a','track-b']);
 await page.locator('[data-favorite-order-cancel]').click();assert.deepEqual(await cardIds(),['track-a','track-b','track-c']);
 await page.emulateMedia({reducedMotion:'reduce'});await page.locator('[data-favorite-order-toggle]').click();
 assert.equal(await page.locator('[data-favorite-order-number]').evaluateAll(inputs=>inputs.every(input=>input.value===''&&!input.hasAttribute('placeholder'))),true);
 await dragSong('track-c','track-a');assert.deepEqual(await cardIds(),['track-c','track-a','track-b']);
 assert.equal(await page.locator('.results-list > .track-card').evaluateAll(cards=>cards.reduce((count,card)=>count+card.getAnimations().length,0)),0);
 await page.locator('[data-favorite-order-cancel]').click();await page.emulateMedia({reducedMotion:'no-preference'});
 await page.locator(`[data-favorite-collection="${collectionId}"]`).click();assert.deepEqual(await cardIds(),['track-a','track-c']);
 await page.locator('[data-favorite-order-toggle]').click();await page.locator('[data-favorite-drag=track-a]').focus();await page.keyboard.press('ArrowDown');
 assert.deepEqual(await cardIds(),['track-c','track-a']);await page.locator('[data-favorite-order-cancel]').click();
 assert.deepEqual(await cardIds(),['track-a','track-c']);
 await page.setViewportSize({width:1440,height:900});
 await page.locator('[data-favorite-order-toggle]').click();await dragSong('track-a','track-c',{after:true});
 assert.deepEqual(await cardIds(),['track-c','track-a']);
 await page.locator('[data-favorite-order-toggle]').click();await page.waitForFunction(()=>favoriteOrderState===null);
 await fs.mkdir('outputs/favorite-order',{recursive:true});
 await page.locator('[data-favorite-order-toggle]').click();
 for(const skin of ['pink','blue'])for(const width of [320,390,1440]){
  await page.evaluate(value=>window.NicokaraSkin.set(value),skin);
  await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:`outputs/favorite-order/order-mode-${skin}-${width}.png`,fullPage:true});
 }
 await page.locator('[data-favorite-order-cancel]').click();
 await page.locator('[data-fav=track-a]').click();await page.locator(`.auth-dialog [name=collection][value="${collectionId}"]`).uncheck();
 await page.locator('.auth-dialog [type=submit]').click();await page.locator('.auth-overlay').waitFor({state:'detached'});
 assert((await listFavoriteCollections(pool,owner)).collections[0].itemIds.includes('track-a'));
 await page.locator('[data-fav=track-c]').click();await page.locator('.auth-dialog [name=collection][value=default]').uncheck();
 await page.locator('.auth-dialog [type=submit]').click();await page.locator('.auth-overlay').waitFor({state:'detached'});
 assert(!(await listFavoriteCollections(pool,owner)).collections[0].itemIds.includes('track-c'));
 await page.locator('[data-page=library]').last().click();
 const connect=async()=>{await page.locator('[data-ktv-room]').click();assert.equal(await page.locator('[name=allowUnverified]').count(),0);await page.locator('[name=ktvRoom]').fill('test');await page.locator('[name=ktvUsername]').fill('Test');await page.locator('.auth-dialog [type=submit]').click();await page.locator('.auth-overlay').waitFor({state:'detached'});};
 await connect();failure='KTV_RESOURCE_UNVERIFIED';
 await page.evaluate(()=>{document.querySelector('[data-ktv-track="track-d"]').click();document.querySelector('[data-ktv-track="track-b"]').click();document.querySelector('[data-ktv-track="track-b"]').click();});
 await page.locator('[data-ktv-skip-check]').waitFor();assert.equal(attempts.length,1);
 await page.screenshot({path:'outputs/favorite-order/resource-confirmation.png'});
 await page.locator('[data-ktv-skip-check]').click();await page.waitForFunction(()=>!document.querySelector('.ktv-status')?.textContent);
 await page.waitForTimeout(180);assert.equal(added.length,2);assert.equal(peak,1);
 assert.deepEqual(added.map(song=>song.title),['测试歌曲 D','测试歌曲 B']);
 assert.equal(attempts[0].song.id,attempts[1].song.id);assert(attempts.slice(1).every(input=>input.skipResourceCheck===true));
 await page.reload();await ready();await page.locator('[data-ktv-track=track-c]').click();await page.waitForTimeout(120);assert.equal(attempts.at(-1).skipResourceCheck,true);
 await page.locator('[data-ktv-room]').click();await page.locator('[data-ktv-disconnect]').click();await connect();failure='KTV_RESOURCE_INVALID';
 await page.locator('[data-toggle-resources=track-d]').click();await page.locator('.video-row [data-ktv-video=video-d]').click();await page.locator('[data-ktv-skip-check]').waitFor();
 assert.equal(attempts.at(-1).skipResourceCheck,false);await page.getByRole('button',{name:'取消，保留检查'}).click();
 await page.locator('[data-ktv-room]').click();await page.locator('[data-ktv-disconnect]').click();await connect();
 await page.locator('.batch-mode-button').click();
 for(const id of ['track-d','track-b','track-a','track-c'])await page.locator(`[data-batch-track="${id}"]`).locator('..').click();
 const numbers=()=>page.locator('[data-batch-track]').evaluateAll(inputs=>Object.fromEntries(inputs.map(input=>[input.dataset.batchTrack,input.nextElementSibling.textContent])));
 assert.deepEqual(await numbers(),{'track-a':'3','track-b':'2','track-c':'4','track-d':'1'});
 await page.locator('[data-batch-track=track-b]').locator('..').click();await page.locator('[data-batch-track=track-b]').locator('..').click();
 assert.deepEqual(await numbers(),{'track-a':'2','track-b':'4','track-c':'3','track-d':'1'});
 await page.locator('[data-batch-video=video-d]').locator('..').click();assert.equal((await numbers())['track-d'],'1');
 for(const skin of ['pink','blue'])for(const width of [320,390,1440]){
  await page.evaluate(value=>window.NicokaraSkin.set(value),skin);await page.setViewportSize({width,height:900});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.equal(await page.locator('.numbered-selection span').first().evaluate(span=>getComputedStyle(span,'::after').content),'none');
  await page.screenshot({path:`outputs/favorite-order/selection-${skin}-${width}.png`,fullPage:true});
 }
 const before=added.length,start=attempts.length;
 await page.locator('[data-ktv-batch]').click();await page.locator('[data-ktv-skip-check]').waitFor();
 assert.equal(attempts.length-start,1);assert.equal(added.length,before);
 await page.locator('[data-ktv-skip-check]').click();
 await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('批量点歌完成'),{},{timeout:20000});
 assert.deepEqual(added.slice(before).map(song=>song.title),['测试歌曲 D','测试歌曲 A','测试歌曲 C','测试歌曲 B']);
 assert.equal(peak,1);
 await page.locator('[data-batch-track=track-d]').locator('..').click();
 await page.locator('[data-batch-favorite]').click();assert.equal(await page.locator('.auth-overlay').count(),0);
 await page.waitForFunction(()=>favoriteCollections.find(collection=>collection.id==='default').itemIds.includes('track-d'));
 await page.evaluate(()=>{
  tracks.push({id:'empty',title:'没有资源的歌曲',tagIds:[]},{id:'unavailable',title:'只有失效资源的歌曲',tagIds:[]});
  versions.push({id:'empty-version',trackId:'empty',displayName:'歌手',tagIds:[]},{id:'unavailable-version',trackId:'unavailable',displayName:'歌手',tagIds:[]});
  videos.push({id:'unavailable-video',songVersionId:'unavailable-version',title:'失效视频',url:'https://www.bilibili.com/video/BV1GyKm6gE5M/?p=5',available:false,tagIds:[]});
  batchSelectedTrackIds.clear();batchSelectedVideoIds.clear();expandedVideos.push('unavailable');rebuildIndexes();render();
 });
 for(const id of ['empty','unavailable']){
  const checkbox=page.locator(`[data-batch-track="${id}"]`);assert.equal(await checkbox.isDisabled(),true);
  await checkbox.locator('..').click({force:true});await page.locator(`[data-track-id="${id}"] h2`).click();assert.equal(await checkbox.isChecked(),false);
 }
 assert.equal(await page.locator('[data-batch-video=unavailable-video]').isDisabled(),true);
 await page.locator('[data-batch-video=unavailable-video]').locator('..').click({force:true});assert.equal(await page.locator('[data-batch-video=unavailable-video]').isChecked(),false);
 for(const selector of ['[data-batch-all]','[data-batch-select-all]']){
  await page.locator(selector).click();assert.deepEqual(await page.evaluate(()=>[...batchSelectedTrackIds].sort()),['track-a','track-b','track-c','track-d']);
  await page.locator('[data-batch-clear]').click();
 }
 await page.evaluate(()=>{batchSelectedTrackIds.add('empty');batchSelectedTrackIds.add('unavailable');batchSelectedVideoIds.add('unavailable-video');render();});
 assert.equal(await page.locator('[data-batch-track]:checked,[data-batch-video]:checked').count(),0);
 assert.equal(await page.locator('[data-ktv-batch]').isDisabled(),true);
 await page.setViewportSize({width:390,height:900});await page.screenshot({path:'outputs/favorite-order/no-resource-disabled.png',fullPage:true});
 await page.evaluate(()=>{editMode=true;render();});
 assert.equal(await page.locator('[data-batch-track=empty]').isDisabled(),false);
 await page.locator('[data-batch-select-all]').click();assert.equal(await page.locator('[data-batch-track]:checked').count(),6);
 await page.reload();await ready();failure=null;
 await page.locator('[data-page=favorites]').click();
 await page.locator('#search').fill('测试歌曲 B');
 await page.waitForFunction(()=>document.querySelectorAll('.track-card').length===1);
 const beforeCollection=added.length;
 await page.getByRole('button',{name:'全部点歌'}).click();
 await page.waitForFunction(()=>document.querySelector('.ktv-status')?.textContent.includes('批量点歌完成'),{},{timeout:20000});
 assert.deepEqual(added.slice(beforeCollection).map(song=>song.title),['测试歌曲 A','测试歌曲 B','测试歌曲 D']);
 assert.deepEqual(errors,[]);
 console.log('Browser: collections, ordering, numbered selections, connection consent, no-resource/invalid selection guards, stale selections and empty-song editing passed.');
}finally{clearInterval(timer);await browser.close();await new Promise(resolve=>server.close(resolve));await work;await db.close();}
