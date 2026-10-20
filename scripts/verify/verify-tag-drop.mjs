import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const fixture=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try {
 for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:900}});
  await page.route('**/api/**',route=>{const url=route.request().url();return route.fulfill({json:url.endsWith('/users/session')?{username:'DragTest'}:url.endsWith('/favorites')?[]:url.includes('/api/library')?{data:fixture,version:'fixture'}:null});});
  await page.goto(pathToFileURL(path.resolve('dist/index.html')).href,{waitUntil:'networkidle'});
  const css=(await fs.readdir('dist/assets')).find(f=>f.endsWith('.css'));await page.addStyleTag({content:await fs.readFile('dist/assets/'+css,'utf8')});
  await page.waitForFunction(()=>currentUser==='DragTest');await page.locator('[data-edit-mode]').click();await page.locator('[data-cancel-edit]').waitFor();
  const result=await page.evaluate(()=>{
   expandedVideos=tracks.map(t=>t.id);render();const dt=new DataTransfer();
   const songTag={id:'drag-test-song',name:'Drag song',scope:'song'},videoTag={id:'drag-test-video',name:'Drag video',scope:'video'};tags.push(songTag,videoTag);rebuildIndexes();
   let renders=0;const originalRender=render;render=function(){renders++;return originalRender();};
   const run=(selector,id,region)=>{
    const el=document.querySelectorAll(selector)[1]||document.querySelector(selector);if(!el)throw Error('Missing '+selector);
    const target=el.dataset.dropVideo||el.dataset.dropTrack;
    window.scrollTo(0,Math.min(450,document.documentElement.scrollHeight-innerHeight));const y=scrollY;
    const panel=document.querySelector('.filter-panel');panel.scrollTop=60;const panelY=panel.scrollTop;
    draggedTagId=id;dt.setData('text/plain',id);el.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt}));
    const dashed=getComputedStyle(el.querySelector(region)).outlineStyle;
    el.dispatchEvent(new DragEvent('dragleave',{bubbles:true,relatedTarget:el.querySelector(region)}));const retained=el.classList.contains('drag-over');
    const before=renders;el.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
    const item=(selector.includes('video')?videos:tracks).find(v=>v.id===target);
    return {dashed,retained,renders:renders-before,y,after:scrollY,panelY,panelAfter:document.querySelector('.filter-panel').scrollTop,assigned:item.tagIds.includes(id),hints:document.querySelectorAll('.drag-over').length};
   };
   const song=run('[data-drop-track]',songTag.id,'.song-edit-tags');const video=run('[data-drop-video]',videoTag.id,'.edit-video-tags');
   draggedTagId=songTag.id;const el=document.querySelector('[data-drop-track]');el.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt}));document.querySelector('[data-drag-tag]').dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));
   return {song,video,cleanup:!document.querySelector('.drag-over')};
  });
  for(const r of [result.song,result.video]){assert.equal(r.dashed,'dashed');assert.equal(r.retained,true);assert.equal(r.renders,1);assert.equal(r.y,r.after);assert.equal(r.panelY,r.panelAfter);assert.equal(r.assigned,true);assert.equal(r.hints,0);}assert.equal(result.cleanup,true);
  console.log(width+'px drag/drop passed: '+JSON.stringify(result));await page.close();
 }
}finally{await browser.close();}

