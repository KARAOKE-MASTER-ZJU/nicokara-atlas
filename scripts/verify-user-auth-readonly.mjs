import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{assert.ok(['GET','OPTIONS'].includes(route.request().method()));return route.continue();});
 await page.goto('https://47.114.43.254',{waitUntil:'networkidle'});
 await page.locator('[data-account]').click();assert.equal(await page.locator('input[type="password"]').count(),1);
 await page.locator('[data-auth-mode]').click();assert.match(await page.locator('.auth-dialog').innerText(),/123456/);
 await page.screenshot({path:'outputs/account-password-ui.png'});assert.deepEqual(errors,[]);
 const response=await page.request.get('https://47.114.43.254/api/favorites?username=someone');assert.equal(response.status(),401);
 console.log(JSON.stringify({success:true,loginPasswordField:true,registrationDefaultVisible:true,unauthenticatedFavoritesRejected:true,pageErrors:errors}));
}finally{await browser.close();}
