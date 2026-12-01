import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const root=path.resolve('dist');
const server=http.createServer(async(req,res)=>{
 try{
  const file=path.resolve(root,'.'+(req.url==='/'?'/index.html':req.url.split('?')[0]));
  if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
  res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]||'text/plain');
  res.end(await fs.readFile(file));
 }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
try{
 for(const skin of ['pink','blue'])for(const width of [320,390,1440]){
  const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(skin=>localStorage.setItem('nicokara-skin',skin),skin);
  await page.route('**/api/**',route=>route.fulfill({json:null}));
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{
   currentUser='Filter test';
   const performers=Array.from({length:12},(_,i)=>({id:'performer-'+i,name:'Singer '+String(i).padStart(2,'0'),aliases:['Alias '+i],scope:'songVersion'}));
   tags.splice(0,tags.length,...performers,
    {id:'project',name:'Project',scope:'track',sidebarScope:'song',sidebarGroup:'我的企划'},
    {id:'custom-song',name:'Custom song',scope:'custom',sidebarScope:'song',sidebarGroup:'歌曲自定义'},
    {id:'off',name:'Off Vocal',scope:'video'},
    {id:'uploader-1',name:'Source One',scope:'video'},
    {id:'unused',name:'Unused',scope:'track'},
    {id:'merged',name:'Merged',scope:'track',mergedInto:'project'});
   tracks.splice(0,tracks.length,
    {id:'a',title:'Song A',tagIds:['project','custom-song','merged']},
    {id:'b',title:'Song B',tagIds:['project']},
    {id:'c',title:'Pending C',tagIds:['project']});
   versions.splice(0,versions.length,
    {id:'va',trackId:'a',displayName:'Singer A',tagIds:performers.slice(0,11).map(t=>t.id)},
    {id:'vb',trackId:'b',displayName:'Singer B',tagIds:['performer-11']});
   videos.splice(0,videos.length,
    {id:'a1',songVersionId:'va',title:'Video A',tagIds:['off','uploader-1'],url:'https://www.bilibili.com/video/BV0000000001/'},
    {id:'a2',songVersionId:'va',title:'Unavailable A',tagIds:[],available:false,url:'https://www.bilibili.com/video/BV0000000002/'},
    {id:'b1',songVersionId:'vb',title:'Video B',tagIds:[],url:'https://www.bilibili.com/video/BV0000000003/'});
   rebuildIndexes();page='resource-search';scheduleLoaded=true;render();
  });
  const mobile=width<=960, panel=page.locator('#resource-filter-panel');
  const drawer=page.getByRole('dialog',{name:'任务筛选'});
  const songTitles=page.locator('.resource-song-row strong');
  const selectedSong=page.getByRole('checkbox',{name:/^Song B\b/});
  const openFilters=async()=>{
   if(!mobile)return;
   await page.getByRole('button',{name:/^筛选(?: · |$)/}).click();
   await drawer.waitFor();
   await page.waitForFunction(()=>{
    const header=document.querySelector('#filter-drawer header')?.getBoundingClientRect();
    return header&&header.width>0&&header.left>=-1&&header.right<=innerWidth+1;
   });
  };
  const closeFilters=async()=>{
   if(!mobile)return;
   await drawer.getByRole('button',{name:'查看 1 首歌曲',exact:true}).click();
   await drawer.waitFor({state:'hidden'});
  };
  await openFilters();
  assert.equal(await page.locator('.task-song').count(),3);
  assert.equal(await panel.locator('[data-label-group="我的企划"]').count(),1);
  assert.equal(await panel.locator('[data-resource-filter="project"] + span + small').textContent(),'3 / 2');
  assert.equal(await panel.locator('[data-resource-filter="off"],[data-resource-filter="unused"],[data-resource-filter="merged"]').count(),0);
  await panel.getByRole('tab',{name:'UP主',exact:true}).click();
  const uploader=panel.getByRole('checkbox',{name:'Source One',exact:true});
  await uploader.check();
  assert.deepEqual(await page.locator('.resource-song-row strong').allTextContents(),['Song A']);
  const tabsFit=await panel.getByRole('tablist').evaluate(list=>{
   const tabs=[...list.querySelectorAll('[role=tab]')];
   return tabs.length===4&&new Set(tabs.map(tab=>tab.offsetTop)).size===1&&tabs.every(tab=>tab.scrollWidth<=tab.clientWidth);
  });
  assert(tabsFit,`four filter dimensions, including UP主 · 1, fit at ${width}px`);
  await uploader.uncheck();
  assert.equal(await page.locator('.task-song').count(),3);
  await panel.getByRole('tab',{name:'歌手',exact:true}).click();
  await panel.getByRole('checkbox',{name:'Singer 00',exact:true}).check();
  await panel.getByRole('checkbox',{name:'Singer 11',exact:true}).check();
  assert.equal(await page.locator('.task-song').count(),2);
  await (mobile?page.locator('[data-drawer-reset]'):panel.locator('[data-resource-reset-filters]')).click();
  await panel.getByRole('searchbox',{name:'搜索标签'}).fill('ＡＬＩＡＳ　１１');
  await panel.getByRole('checkbox',{name:'Singer 00',exact:true}).waitFor({state:'hidden'});
  await panel.getByRole('checkbox',{name:'Singer 11',exact:true}).check();
  await closeFilters();
  assert.deepEqual(await songTitles.allTextContents(),['Song B']);
  await selectedSong.check();
  await page.locator('.resource-song-panel [data-clear-filters]').click();
  assert.equal(await page.locator('.task-song').count(),3);
  assert(await selectedSong.isChecked());
  await openFilters();
  await panel.getByRole('tab',{name:'属性',exact:true}).click();
  await panel.getByRole('checkbox',{name:'Custom song',exact:true}).check();
  await closeFilters();
  assert.deepEqual(await songTitles.allTextContents(),['Song A']);
  await page.locator('.resource-song-panel [data-clear-filters]').click();
  await selectedSong.waitFor();
  const search=page.getByRole('searchbox',{name:'搜索歌名或资源标题'});
  await search.fill('Video A');
  await selectedSong.waitFor({state:'hidden'});
  assert.deepEqual(await songTitles.allTextContents(),['Song A']);
  await search.clear();
  await selectedSong.waitFor();
  await page.getByRole('checkbox',{name:'只看已选'}).check();
  assert.deepEqual(await songTitles.allTextContents(),['Song B']);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  await fs.mkdir('outputs/resource-filters',{recursive:true});
  await page.locator('#task-resources').screenshot({path:`outputs/resource-filters/${skin}-${width}.png`});
  await page.evaluate(()=>{
   window.testVocalJob={id:'vocal-test',status:'queued',total:1,completed:0,labeled:0,review_count:0,failed:0,skipped:0,estimated_seconds:90};
   cloud.startVocalJob=()=>new Promise(resolve=>window.acceptVocal=()=>resolve(window.testVocalJob));
   cloud.getVocalJobs=()=>new Promise(()=>{});
   cloud.pauseVocalJob=async()=>({...window.testVocalJob,status:'paused'});
   cloud.cancelVocalJob=async()=>({...window.testVocalJob,status:'cancelled'});
  });
  await page.locator('[data-task-vocal]').click();
  assert.equal(await page.locator('[data-task-vocal]').textContent(),'正在提交…');
  assert.equal(await page.locator('[data-task-vocal]').isDisabled(),true);
  await page.evaluate(()=>window.acceptVocal());
  await page.getByText('排队中',{exact:true}).waitFor();
  assert(await selectedSong.isChecked());
  await page.getByRole('button',{name:'暂停',exact:true}).click();
  await page.getByRole('button',{name:'继续',exact:true}).waitFor();
  await page.getByRole('button',{name:'停止',exact:true}).click();
  await page.getByText('已停止',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  await page.close();console.log(`Task song filters: singers, custom groups, counts, aliases, multi-select and selections verified at ${skin} ${width}px`);
 }
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
