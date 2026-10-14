import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const library=JSON.parse(await fs.readFile('tests/fixtures/published-library.json','utf8'));
library.tracks=library.tracks.slice(0,3);
const ids=new Set(library.tracks.map(t=>t.id));
library.versions=library.versions.filter(v=>ids.has(v.trackId));
const versionIds=new Set(library.versions.map(v=>v.id));
library.videos=library.videos.filter(v=>versionIds.has(v.songVersionId));
library.tracks[0].releaseDate={date:'2016-08-03',source:'llfans',sourceUrl:'https://ll-fans.jp/data/song/1',basis:'song-release'};
library.tracks[1].releaseDate={date:'2099-01-01',source:'llfans',sourceUrl:'https://ll-fans.jp/data/song/2',basis:'earliest-known-disc'};
delete library.tracks[2].releaseDate;
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const send=body=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
 if(url.pathname==='/api/library')return send({data:library,version:'release-test'});
 if(url.pathname==='/api/users/session')return send({username:'release-test-user'});
 if(url.pathname==='/api/favorites')return send([]);
 if(url.pathname.startsWith('/api/'))return send(null);
 if(url.pathname==='/src/cloud-config.js'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end("window.NICOKARA_CLOUD_CONFIG={provider:'ecs',apiBase:''};");}
 const target=path.resolve('dist','.'+url.pathname+(url.pathname==='/'?'index.html':''));
 if(!target.startsWith(path.resolve('dist')+path.sep)){res.writeHead(403);return res.end();}
 try{const data=await fs.readFile(target);res.writeHead(200,{'Content-Type':({'.js':'application/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(target)]||'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch({headless:true,channel:process.env.NICOKARA_BROWSER_CHANNEL||undefined});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`http://127.0.0.1:${server.address().port}/`);
 await page.waitForFunction(()=>document.querySelectorAll('.song-release-date').length===2);
 assert.equal(await page.locator('.song-release-date').count(),2);
 assert.match(await page.locator('.song-release-date').nth(0).innerText(),/^2016-08-03$/);
 assert.match(await page.locator('.song-release-date').nth(1).innerText(),/^2099-01-01$/);
 assert.equal(await page.locator('.track-card').nth(2).locator('.song-release-date').count(),0);
 const checkAlignment=async()=>{
  const singer=await page.locator('.track-performers-inline').first().boundingBox();
  const date=await page.locator('.song-release-date').first().boundingBox();
  assert(date.x>=singer.x+singer.width,'Date follows performer');
  assert(Math.abs(date.y-singer.y)<2,'Date aligns with performer');
  assert.equal(await page.locator('.song-release-date a').count(),0);
  assert.equal(await page.locator('.song-release-date time').first().evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
 };
 await checkAlignment();
 await page.setViewportSize({width:390,height:844});
 await checkAlignment();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await fs.mkdir('outputs/song-release-browser',{recursive:true});
 await page.screenshot({path:'outputs/song-release-browser/mobile.png',fullPage:true});
 await page.setViewportSize({width:1280,height:900});
 await page.screenshot({path:'outputs/song-release-browser/desktop.png',fullPage:true});
 await page.locator('[data-edit-mode]').click();
 await page.locator('[data-edit-song-name]').first().click();
 await page.getByLabel('歌曲发布时间',{exact:true}).fill('2015-01-02');
 await page.getByLabel('日期来源链接（选填）').fill('https://example.com/release');
 await page.getByRole('button',{name:'应用修改',exact:true}).click();
 assert.match(await page.locator('.song-release-date').first().innerText(),/2015-01-02/);
 await page.locator('[data-edit-song-name]').first().click();
 assert.equal(await page.getByLabel('歌曲发布时间',{exact:true}).inputValue(),'2015-01-02');
 await page.getByLabel('歌曲发布时间',{exact:true}).fill('');
 assert.equal(await page.getByLabel('日期来源链接（选填）').inputValue(),'');
 await page.getByRole('button',{name:'应用修改',exact:true}).click();
 assert.equal(await page.locator('.track-card').first().locator('.song-release-date').count(),0);
 assert.deepEqual(errors,[]);
 console.log('Song release browser checks passed: plain date/future/hidden unknown, mobile layout, manual edit and clear.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
