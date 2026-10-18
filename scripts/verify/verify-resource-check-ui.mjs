import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const fixture={tags:[{id:'off',name:'Off Vocal',scope:'video'},{id:'resource-unavailable',name:'资源不可用',scope:'video',category:'资源状态'}],tracks:[{id:'t',title:'Test song',tagIds:[],aliases:[]}],versions:[{id:'v',trackId:'t',displayName:'',tagIds:[],note:''}],videos:[{id:'good',songVersionId:'v',title:'Available resource',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/',platform:'Bilibili',tagIds:['off'],available:true},{id:'bad',songVersionId:'v',title:'Unavailable resource',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2',platform:'Bilibili',tagIds:['resource-unavailable'],available:false}]};
await fs.mkdir('outputs/resource-check-ui',{recursive:true});
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try{for(const skin of ['pink','blue'])for(const width of [390,1440]){
 const page=await browser.newPage({viewport:{width,height:900},ignoreHTTPSErrors:true}),errors=[];let submits=0,selection;
 page.on('pageerror',e=>errors.push(e.stack));
 const job={id:'check-job',status:'queued',total:2,groups:1,completedGroups:0,checked:0,unavailable:0,failed:0,skipped:0};
 await page.route('**/api/**',route=>{
  const request=route.request(),url=request.url();
  if(url.endsWith('/users/session'))return route.fulfill({json:{username:'Test'}});
  if(url.endsWith('/favorites'))return route.fulfill({json:[]});
  if(url.endsWith('/resource-jobs'))return route.fulfill({json:null});
  if(url.includes('/import-reviews'))return route.fulfill({json:{items:[],total:0}});
  if(url.includes('/api/library')&&request.method()==='GET')return route.fulfill({json:{data:fixture,version:'fixture'}});
  if(url.endsWith('/resource-checks')){
   if(request.method()==='POST'){submits++;selection=request.postDataJSON().videoIds;return route.fulfill({json:job});}
   return route.fulfill({json:{jobs:submits?[job]:[]}});
  }
  return route.fulfill({json:{jobs:[]}});
 });
 await page.goto(process.argv.includes('--online')?'https://47.114.43.254/':pathToFileURL(path.resolve('dist/index.html')).href,{waitUntil:'networkidle'});
 if(!process.argv.includes('--online'))await page.addStyleTag({content:await fs.readFile(path.join('dist/assets',(await fs.readdir('dist/assets')).find(name=>name.endsWith('.css'))),'utf8')});
 await page.waitForFunction(()=>currentUser==='Test');
 await page.evaluate(s=>window.NicokaraSkin.set(s),skin);
 await page.locator('[data-toggle-resources]').click();
 const resource=page.locator('[data-resource-id=bad]');
 assert.equal(await resource.locator('strong').evaluate(el=>getComputedStyle(el).textDecorationLine),'line-through');
 assert.equal(await resource.getByRole('button',{name:'资源不可用',exact:true}).count(),1);
 await page.locator('[data-edit-mode]').click();
 await page.getByRole('button',{name:'批量选择',exact:true}).click();
 assert.equal(await page.locator('[data-check-resources]').isDisabled(),true);
 assert.equal(await page.locator('[data-label-vocal]').evaluate(el=>el.nextElementSibling?.hasAttribute('data-check-resources')),true);
 await page.locator('[data-batch-resources]').click();
 assert.equal(await page.locator('[data-check-resources]').isEnabled(),true);
 await page.screenshot({path:`outputs/resource-check-ui/${skin}-${width}-selection.png`});
 await page.evaluate(()=>{tracks[0].title='Unsaved draft';});
 await page.locator('[data-check-resources]').click();
 assert.equal(submits,0);assert.match(await page.locator('.edit-notice').innerText(),/先保存/);
 await page.evaluate(()=>{tracks[0].title='Test song';});
 await page.locator('[data-check-resources]').click();
 await page.locator('[data-resource-check-host] .resource-progress-card').waitFor();
 assert.deepEqual([...selection].sort(),['bad','good']);assert.equal(submits,1);
 await page.reload();await page.locator('[data-admin-page]').click();
 await page.locator('[data-resource-check-host] .resource-progress-card').waitFor();
 assert.match(await page.locator('[data-resource-check-host]').innerText(),/2 个资源|0 \/ 2 个资源/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 job.status='completed';job.checked=1;job.unavailable=1;job.completedGroups=1;
 await page.evaluate(()=>pollResourceChecks());
 assert.match(await page.locator('[data-resource-check-host]').innerText(),/资源检查完成/);
 await page.screenshot({path:`outputs/resource-check-ui/${skin}-${width}-progress.png`});
 assert.deepEqual(errors,[]);await page.close();
 console.log(`${skin} ${width}px: button order, selection, draft protection, strike-through, persisted progress passed`);
}}finally{await browser.close();}
