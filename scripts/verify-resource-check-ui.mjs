import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const fixture={tags:[{id:'off',name:'Off Vocal',scope:'video'},{id:'resource-unavailable',name:'资源不可用',scope:'video'}],tracks:[{id:'t',title:'Test song',tagIds:[],aliases:[]},{id:'other',title:'Another song',tagIds:[],aliases:[]}],versions:[{id:'v',trackId:'t',displayName:'Test singer',tagIds:[],note:''},{id:'v2',trackId:'other',displayName:'Singer',tagIds:[],note:''}],videos:[{id:'good',songVersionId:'v',title:'Available resource',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/',platform:'Bilibili',tagIds:['off'],available:true},{id:'private',songVersionId:'v',title:'Private resource',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2',platform:'Bilibili',tagIds:['resource-unavailable'],available:false,resourceCheck:{reasonCode:'owner_only',status:'unavailable'}}]};
let requests=[];
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const send=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
 if(url.pathname.startsWith('/api/')){
  if(req.method==='POST'){
   let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');requests.push({route:url.pathname,body});
   if(url.pathname==='/api/resource-checks')await new Promise(resolve=>setTimeout(resolve,600));
   if(url.pathname==='/api/resource-jobs')return send({id:'search',status:'queued',track_ids:body.trackIds,completed:0,added:0,failures:[]});
   return send({id:'test',status:'queued',total:1,groups:1,checked:0,unavailable:0,failed:0,skipped:0,completed:0,labeled:0,review_count:0});
  }
  if(url.pathname==='/api/library')return send({data:fixture,version:'fixture'});
  if(url.pathname==='/api/users/session')return send({username:'UI Preview'});
  if(url.pathname==='/api/favorites')return send([]);
  if(url.pathname==='/api/resource-checks')await new Promise(resolve=>setTimeout(resolve,600));
   if(url.pathname==='/api/resource-jobs')return send(null);
  if(url.pathname==='/api/import-reviews')return send({items:[],total:0});
  return send({jobs:[],tasks:[]});
 }
 if(url.pathname==='/src/cloud-config.js'){res.setHeader('Content-Type','application/javascript');return res.end("window.NICOKARA_CLOUD_CONFIG={provider:'ecs',apiBase:''};");}
 const file=path.resolve('dist','.'+(url.pathname==='/'?'/index.html':url.pathname));
 if(!file.startsWith(path.resolve('dist')+path.sep)){res.writeHead(403);return res.end();}
 try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[path.extname(file)]||'application/octet-stream');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||'msedge'});
await fs.mkdir('outputs/resource-check-ui',{recursive:true});
try{for(const skin of ['pink','blue'])for(const width of [390,1440]){
 requests=[];const page=await browser.newPage({viewport:{width,height:960}}),errors=[];
 page.on('pageerror',e=>errors.push(e.stack));
 await page.addInitScript(s=>localStorage.setItem('nicokara-skin',s),skin);
 await page.goto(`http://127.0.0.1:${server.address().port}/`);
 await page.waitForFunction(()=>document.querySelector('[data-account]')?.textContent==='UI Preview');
 await page.locator('[data-edit-mode]').click();await page.getByRole('button',{name:'批量选择',exact:true}).click();
 assert.equal(await page.getByRole('button',{name:'查找原唱',exact:true}).count(),0);
 assert.equal(await page.locator('[data-check-resources],[data-label-vocal]').count(),0);
 await page.locator('[data-batch-all]').click();
 const colors=await page.locator('.batch-export-bar').evaluate(el=>['[data-batch-delete]','[data-batch-delete-tags]'].map(s=>{const c=getComputedStyle(el.querySelector(s));return[c.backgroundColor,c.color,c.borderColor];}));
 assert.deepEqual(colors[0],colors[1]);
 await page.locator('[data-batch-delete-tags]').click();await page.screenshot({path:`outputs/resource-check-ui/${skin}-${width}-delete-tags.png`});
 await page.locator('[data-tag-cancel]').click();await page.locator('[data-edit-mode]').click();
 await page.locator('[data-admin-page]').click();
 assert(await page.locator('[data-task-check]').isDisabled());assert(await page.locator('[data-task-vocal]').isDisabled());
 await page.locator('[data-task-expand="t"]').click();await page.locator('[data-resource-track="t"]').check();
 assert.equal(await page.locator('[data-task-video]:checked').count(),2);
 await page.locator('[data-task-video="good"]').uncheck();assert.equal(await page.locator('[data-resource-track="t"]').isChecked(),false);
 assert.equal(await page.locator('[data-task-video]:checked').count(),1);
 await page.locator('[data-resource-clear]').click();await page.locator('[data-task-video="good"]').check();
 await page.screenshot({path:`outputs/resource-check-ui/${skin}-${width}-tasks.png`});
 await page.locator('[data-task-check]').click();
 await page.locator('[data-resource-clear]').click();
 await page.waitForFunction(()=>!resourceCheckSubmitting);
 assert.deepEqual(requests.find(r=>r.route==='/api/resource-checks').body.videoIds,['good']);
 assert(await page.locator('[data-task-check]').isDisabled());
 await page.locator('[data-task-video="good"]').check();
 await page.locator('[data-task-vocal]').click();await page.waitForFunction(()=>!vocalSubmitting);
 const vocal=requests.find(r=>r.route==='/api/vocal-jobs');assert.deepEqual(vocal.body.videoIds,['good']);assert.equal(vocal.body.relabel,true);
 await page.locator('[data-resource-start]').click();await page.waitForFunction(()=>!resourceSearchSubmitting);
 assert.deepEqual(requests.find(r=>r.route==='/api/resource-jobs').body.trackIds,['t']);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 assert.deepEqual(errors,[]);await page.close();console.log(`${skin} ${width}px: task selection, all three submissions, tag colors and responsive layout passed`);
}}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
