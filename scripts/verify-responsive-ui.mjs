import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
const output='outputs/original-ui';await fs.mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true,channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});const report=[];
try{for(const [width,height] of [[320,740],[390,844],[430,932],[768,1024],[820,1180],[1024,768],[1366,768],[1920,1080],[2560,1440]]){
const page=await browser.newPage({viewport:{width,height}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:8790/',{waitUntil:'networkidle'});
await page.locator('[data-expand-all]').click();
for(const mode of ['library','edit','resource']){
if(mode==='edit')await page.locator('[data-edit-mode]').click();
if(mode==='resource'){await page.locator('[data-cancel-edit]').click();await page.locator('[data-admin-page]').click();}
const metrics=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,offscreen:[...document.querySelectorAll('button,input,select,.track-head h2,.video-info strong')].filter(e=>{const b=e.getBoundingClientRect();return b.width&&b.height&&(b.right>innerWidth+1||b.left< -1)}).slice(0,8).map(e=>({text:e.textContent.slice(0,40),class:e.className})),pink:getComputedStyle(document.documentElement).getPropertyValue('--aya-pink')}));
await page.screenshot({path:`${output}/${width}-${mode}.png`});report.push({width,height,mode,...metrics,errors});
}await page.close();}
}finally{await browser.close();}await fs.writeFile(`${output}/report.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report));if(report.some(r=>r.overflow||r.offscreen.length||r.errors.length))process.exitCode=1;
