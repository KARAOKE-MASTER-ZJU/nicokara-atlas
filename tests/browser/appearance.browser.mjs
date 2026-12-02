import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const engine=process.env.NICOKARA_BROWSER_ENGINE||'chromium';
const browsers=require(process.env.NICOKARA_PLAYWRIGHT_MODULE||'playwright');
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const projects=[
 {id:'metadata-project:bandori',name:'BanG Dream!',category:'企划',scope:'track'},
 {id:'series-poppin',name:"Poppin'Party",category:'系列与组合',scope:'track'},
 {id:'series-afterglow',name:'Afterglow',category:'系列与组合',scope:'track'}
];
library.tags.push(...projects);
const bandori=new Map([["Poppin'Party",projects[1].id],['Afterglow',projects[2].id]]);
const seriesBySong=new Map(library.versions.flatMap(version=>bandori.has(version.displayName)?[[version.trackId,bandori.get(version.displayName)]]:[]));
for(const track of library.tracks)if(seriesBySong.has(track.id))track.tagIds.push(projects[0].id,seriesBySong.get(track.id));
const favorites=library.tracks.slice(0,3).map(track=>track.id);
const baseline=process.argv[2];
const roots=baseline?[baseline,'dist']:['dist'];
const browser=await browsers[engine].launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||undefined});
const snapshots=new Map();
await fs.mkdir('outputs/appearance',{recursive:true});
try {
 for(const [revision,directory] of roots.entries()){
  const root=path.resolve(directory);
  const server=http.createServer(async(req,res)=>{
   const url=new URL(req.url,'http://localhost');
   const send=body=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));};
   if(req.method!=='GET'){res.writeHead(405);return res.end();}
   if(url.pathname.startsWith('/api/')){
    if(url.pathname==='/api/library')return send({data:library,version:'fixture'});
    if(url.pathname==='/api/users/session')return send({username:'UI Preview'});
    if(url.pathname==='/api/favorites')return send(favorites);
    if(url.pathname==='/api/favorite-collections')return send({favorites,collections:[
     {id:'default',name:'默认收藏夹',itemIds:favorites},{id:'setlist',name:'练歌合集',itemIds:favorites.slice(1)}
    ]});
    if(url.pathname==='/api/resource-jobs')return send({
     id:'appearance-search',job_type:'search',status:'running',track_ids:favorites,completed:1,added:2,failures:[],
     current_title:library.tracks[0].title,estimated_seconds:90
    });
    if(url.pathname==='/api/vocal-jobs')return send({jobs:[{
     id:'appearance-vocal',status:'completed',total:4,completed:4,labeled:3,review_count:1,failed:0,skipped:0
    }]});
    if(url.pathname==='/api/import-reviews')return send({items:[],total:0});
    return send({jobs:[],tasks:[]});
   }
   if(url.pathname==='/src/cloud-config.js'){res.setHeader('Content-Type','application/javascript');return res.end("window.NICOKARA_CLOUD_CONFIG={provider:'ecs',apiBase:''};");}
   const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
   if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
   try{res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
   for(const skin of ['pink','blue'])for(const width of [320,390,820,1440]){
    const page=await browser.newPage({viewport:{width,height:width<=960?844:900}, reducedMotion:'reduce'}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(skin=>localStorage.setItem('nicokara-skin',skin),skin);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(()=>document.querySelector('[data-account]')?.textContent==='UI Preview');
    // Compare settled states, not different frames of a hover transition.
    await page.addStyleTag({content:'*, *::before, *::after { transition: none !important; }'});
    const capture=async state=>{
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     const value=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,nodes:[...document.querySelectorAll('#root *, .site-filing *')].map(element=>{
      const style=getComputedStyle(element),rect=element.getBoundingClientRect();
      const properties=['display','position','color','backgroundColor','fontSize','fontFamily','fontWeight','lineHeight','padding','margin','gap','border','borderRadius','overflow','boxShadow','outline','width','height','maxHeight','flexDirection','gridTemplateColumns'];
      return {tag:element.tagName,classes:element.className,style:Object.fromEntries(properties.map(key=>[key,style[key]])),rect:[rect.x,rect.y,rect.width,rect.height].map(n=>Math.round(n*100)/100)};
     })}));
     assert.equal(value.overflow,false,`${skin}/${width}/${state} overflow`);
     const key=`${skin}-${width}-${state}`;
     if(revision===0&&baseline)snapshots.set(key,value);
     else if(baseline)assert.deepEqual(value,snapshots.get(key),key+' changed appearance');
     if((!baseline||revision===1)&&[390,1440].includes(width))await page.screenshot({path:`outputs/appearance/${key}.png`});
    };
    await capture('library');
    await page.locator('[data-expand-all]').click();await capture('resources');
    await page.locator('[data-expand-all]').click();
    if(width<=960&&await page.locator('[data-open-filters=catalog]').count()){
     await page.locator('[data-open-filters=catalog]').click();
     await page.getByRole('dialog',{name:'曲库筛选'}).waitFor();
     await page.waitForFunction(()=>document.querySelector('.filter-drawer-scroll').scrollLeft<1);
     await capture('filters');
     await page.keyboard.press('Escape');
     await page.locator('#filter-drawer').waitFor({state:'hidden'});
    }
    await page.locator('[data-page=favorites]').click();await capture('favorites');
    await page.locator('[data-page=library]').last().click();
    await page.locator('[data-edit-mode]').click();
    await page.locator('[data-save-edit]').waitFor();await capture('edit');
    await page.locator('[data-cancel-edit]').click();
    await page.locator('[data-backup]').click();await capture('backup');
    if(await page.locator('dialog.auth-overlay[closedby=any]').count()){
     await page.getByRole('heading',{name:'备份与恢复'}).click();
     assert(await page.getByRole('dialog',{name:'备份与恢复'}).isVisible());
     await page.mouse.click(2,2);
     await page.locator('.auth-overlay').waitFor({state:'detached'});
    }else await page.locator('[data-auth-close]').click();
    await page.locator('[data-ktv-room]').click();await capture('ktv');await page.keyboard.press('Escape');
    await page.locator('.auth-overlay').waitFor({state:'detached'});
    await page.locator('[data-admin-page]').click();
    const taskTabs=page.getByRole('tablist',{name:'任务分区'});
    if(await taskTabs.count()){
     await page.locator('#resourceSearchProgress progress').waitFor();
     assert.equal(await page.locator('#resourceSearchProgress progress').getAttribute('value'),'1');
     await capture('tasks');
     for(const [tab,state] of [['添加歌曲','add'],['链接导入与待核对','import'],['定时任务与订阅','schedules']]){
      await taskTabs.getByRole('tab',{name:tab,exact:true}).click();
      await capture(state);
     }
    }else{
     await page.locator('[data-schedule-list-host]').waitFor();
     await capture('tasks');
    }
    assert.deepEqual(errors,[]);await page.close();
    console.log(`${directory}: ${skin} ${width}, library, dialogs and tasks passed`);
   }
  } finally {await new Promise(resolve=>server.close(resolve));}
 }
} finally {await browser.close();}
