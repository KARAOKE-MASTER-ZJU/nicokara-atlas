import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const data={tags:[{id:'unrecorded',name:'未收录',scope:'track'}],tracks:[{id:'t',title:'Test Song',aliases:[],tagIds:['unrecorded']}],versions:[{id:'v',trackId:'t',displayName:'',tagIds:[]}],videos:[]};
const server=http.createServer(async(req,res)=>{try{const file=path.join(path.resolve('dist'),req.url==='/'?'index.html':decodeURIComponent(req.url));res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'text/html');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try{for(const width of [1440,390]){
 const page=await browser.newPage({viewport:{width,height:950}});const errors=[];page.on('pageerror',e=>errors.push(e.message));let logged=false;
 await page.route('**/api/**',async route=>{const url=route.request().url();if(url.includes('/api/library'))return route.fulfill({json:{data,version:'fixture'}});if(url.endsWith('/users/session'))return route.fulfill({status:logged?200:401,json:logged?{username:'TestUser'}:{message:'请先登录'}});if(url.endsWith('/users/login')){logged=true;return route.fulfill({json:{username:'TestUser',access_token:'fixture-token'}});}if(url.endsWith('/users/logout')){logged=false;return route.fulfill({json:{success:true}});}if(url.endsWith('/favorites'))return route.fulfill({json:[]});return route.fulfill({json:null});});
 await page.goto(`http://127.0.0.1:${server.address().port}/`,{waitUntil:'networkidle'});
 for(const selector of ['[data-page="favorites"]','[data-admin-page]','[data-edit-mode]','[data-backup]','[data-fav]']){
  assert.equal(await page.locator(selector).isVisible(),true,selector);await page.locator(selector).click();assert.equal(await page.locator('.auth-dialog h2').innerText(),'用户登录');await page.locator('[data-auth-close]').click();
 }
 await page.evaluate(()=>toggleEditMode());assert.equal(await page.locator('.auth-dialog h2').innerText(),'用户登录');await page.locator('[data-auth-close]').click();
 await page.locator('[data-account]').click();await page.locator('input[name="username"]').fill('TestUser');await page.locator('input[name="password"]').fill('password');await page.locator('.auth-dialog button[type="submit"]').click();await page.waitForFunction(()=>currentUser==='TestUser');
 for(const selector of ['[data-page="favorites"]','[data-admin-page]','[data-edit-mode]','[data-backup]','[data-fav]'])assert.equal(await page.locator(selector).isVisible(),true,selector);
 await page.locator('[data-edit-mode]').click();await page.waitForFunction(()=>editMode);await page.locator('[data-cancel-edit]').click();
 await page.locator('[data-backup]').click();assert.equal(await page.locator('.backup-dialog').isVisible(),true);await page.locator('[data-auth-close]').click();
 await page.locator('[data-admin-page]').click();assert.equal(await page.locator('.resource-search-page').isVisible(),true);
 await page.locator('[data-account]').click();await page.locator('[data-logout]').click();await page.waitForFunction(()=>!currentUser);assert.equal(await page.locator('[data-admin-page]').isVisible(),true);assert.equal(await page.locator('.resource-search-page').count(),0);await page.locator('[data-admin-page]').click();assert.equal(await page.locator('.auth-dialog h2').innerText(),'用户登录');
 assert.deepEqual(errors,[]);console.log(JSON.stringify({width,anonymousRestricted:true,loginUnlocks:true,logoutLocks:true}));await page.close();
}}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
