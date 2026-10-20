import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE||'playwright');
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const baseline=process.argv[2];
const roots=baseline?[baseline,'dist']:['dist'];
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||undefined});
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
    if(url.pathname==='/api/favorites')return send([]);
    if(url.pathname==='/api/resource-jobs')return send(null);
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
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(skin=>localStorage.setItem('nicokara-skin',skin),skin);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(()=>document.querySelector('[data-account]')?.textContent==='UI Preview');
    // Compare settled states, not different frames of a hover transition.
    await page.addStyleTag({content:'*, *::before, *::after { transition: none !important; animation: none !important; }'});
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
    await page.locator('[data-backup]').click();await capture('backup');await page.locator('[data-auth-close]').click();
    await page.locator('[data-admin-page]').click();await page.locator('[data-schedule-list-host]').waitFor();
    await page.waitForFunction(()=>!document.querySelector('[data-schedule-list-host]')?.textContent.includes('正在读取'));
    await capture('tasks');
    assert.deepEqual(errors,[]);await page.close();
    console.log(`${directory}: ${skin} ${width}, library/resources/backup/tasks passed`);
   }
  } finally {await new Promise(resolve=>server.close(resolve));}
 }
} finally {await browser.close();}
