import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const root=path.resolve('dist');
const server=http.createServer(async(req,res)=>{try{const file=path.resolve(root,'.'+(req.url==='/'?'/index.html':req.url.split('?')[0]));if(!file.startsWith(root+path.sep)){res.writeHead(403);return res.end();}res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]||'text/plain');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,channel:'chrome'});
try{
 for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>route.fulfill({json:null}));
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.evaluate(()=>{
   currentUser='Subscription test';page='resource-search';
   window.savedSubscriptions=[1,2].map(i=>({id:'sub-'+i,name:'订阅收藏集更新',kind:'subscription',config:{input:`https://space.bilibili.com/123/lists/${i}?type=season`,sourceKind:'season',cadence:'weekly',weekday:1,time:'00:00',sourceInfo:{title:'收藏集 '+i,ownerName:'测试 UP',ownerId:'123',count:40,kind:'season'}},enabled:true}));
   window.submissions=[];window.failOnce=true;
   cloud.getSchedules=async()=>({tasks:structuredClone(window.savedSubscriptions)});
   cloud.saveSchedule=async input=>{window.submissions.push(structuredClone(input));if(input.sharedTiming){window.savedSubscriptions.forEach(task=>Object.assign(task.config,{cadence:input.config.cadence,time:input.config.time,weekday:input.config.weekday}));return;}if(input.config.input.includes('/4?')&&window.failOnce){window.failOnce=false;throw Error('测试保存失败');}window.savedSubscriptions.push({...input,id:'new-'+window.submissions.length,enabled:true});};
   scheduledTasks=structuredClone(window.savedSubscriptions);scheduleLoaded=true;render();
  });
  assert.equal(await page.locator('.schedule-subscriptions').count(),1);assert.equal(await page.locator('.subscription-row').count(),2);
  assert.equal(await page.locator('.subscription-details a').first().textContent(),'测试 UP');
  assert.equal(await page.locator('.subscription-row strong').first().textContent(),'收藏集 1');
  await page.locator('[data-schedule-new="subscription"]').click();
  await page.locator('[data-schedule-form] [name=input]').fill('https://space.bilibili.com/123/lists/3?type=season');
  await page.locator('[data-subscription-add]').click();await page.locator('[data-schedule-form] [name=input]').nth(1).fill('https://space.bilibili.com/123/lists/4?type=season');
  await page.locator('[data-subscription-add]').click();await page.locator('[data-subscription-remove="2"]').click();
  assert.equal(await page.locator('[data-schedule-form] [name=input]').count(),2);
  await page.locator('[data-schedule-form] [type=submit]').click();
  await page.waitForFunction(()=>!scheduleBusy&&scheduleDraft?.collectionInputs.length===1);
  assert.match(await page.locator('[data-schedule-notice]').textContent(),/已保存 1 个/);
  assert.match(await page.locator('[data-schedule-form] [name=input]').inputValue(),/\/4\?/);
  await page.locator('[data-schedule-form] [type=submit]').click();await page.waitForFunction(()=>!scheduleBusy&&!scheduleDraft);
  assert.equal(await page.evaluate(()=>window.submissions.length),3);assert.equal(await page.locator('.subscription-row').count(),4);
  assert.equal(await page.locator('.subscription-row .schedule-times').count(),0);
  await page.locator('[data-subscription-timing]').click();await page.locator('[data-schedule-form] [name=cadence]').selectOption('daily');await page.locator('[data-schedule-form] [name=time]').fill('04:30');
  await page.locator('[data-schedule-form] [type=submit]').click();await page.waitForFunction(()=>!scheduleBusy&&!scheduleDraft);
  assert.equal(await page.evaluate(()=>window.savedSubscriptions.every(task=>task.config.cadence==='daily'&&task.config.time==='04:30')),true);
  assert.match(await page.locator('.subscription-group-heading').textContent(),/每天 04:30/);
  await page.locator('[data-schedule-edit="sub-1"]').click();assert.equal(await page.locator('[data-subscription-add]').count(),0);
  assert.equal(await page.locator('[data-schedule-form] [name=input]').count(),1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  await fs.mkdir('outputs/subscription-ui',{recursive:true});await page.screenshot({path:`outputs/subscription-ui/${width}.png`,fullPage:true});
  await page.close();console.log(`Grouped subscriptions and multi-add verified at ${width}px`);
 }
}finally{await browser.close();await new Promise(r=>server.close(r));}
