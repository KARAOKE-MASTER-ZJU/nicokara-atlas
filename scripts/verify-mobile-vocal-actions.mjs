import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url),{chromium}=require(process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,channel:'chrome'});
try{
 for(const width of [320,390,700,701,800,1440]){
  const page=await browser.newPage({viewport:{width,height:1000}});
  await page.goto(pathToFileURL(path.resolve('dist/index.html')).href);
  const css=(await fs.readdir('dist/assets')).find(name=>name.endsWith('.css'));await page.addStyleTag({content:await fs.readFile('dist/assets/'+css,'utf8')});
  await page.evaluate(()=>{document.body.innerHTML='<main style="padding:12px;min-width:0"><div class="batch-export-bar"><div class="batch-export-summary"><strong>已选 1 首歌曲 · 4 个资源</strong><button>选择所有歌曲</button><button>选择所有资源</button><button>全选本页歌曲</button><button>全选本页资源</button><button>清空选择</button></div><button class="batch-export-button">删除</button><button>删除标签</button><span class="batch-resource-actions"><button class="batch-export-button">查找原唱</button><button class="batch-export-button">标注Vocal</button><button class="batch-export-button">检查资源</button></span></div></main>';});
  const boxes=await page.locator('.batch-resource-actions>button').evaluateAll(buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}));
  if(width<=700){assert(boxes[1].y>=boxes[0].y+boxes[0].height);assert(boxes[2].y>=boxes[1].y+boxes[1].height);assert.equal(boxes[0].x,boxes[2].x);}
  else{assert.equal(boxes[0].y,boxes[2].y);assert(boxes[2].x>boxes[1].x);}
  const bar=await page.locator('.batch-export-bar').boundingBox();for(const b of boxes){assert(b.x>=bar.x);assert(b.x+b.width<=bar.x+bar.width+1,`button overflow at ${width}px`);assert(b.height>=40);}
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`page overflow at ${width}px`);
  await page.screenshot({path:`outputs/vocal-actions-${width}.png`});await page.close();
 }
 console.log('Phone actions stack vertically; desktop actions remain horizontal.');
}finally{await browser.close();}
