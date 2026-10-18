import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('src/app/core/video-navigation.js','utf8');
const url='https://www.bilibili.com/video/BV1xx411c7mD/?p=2';
function context(ua){const timers=new Map(),listeners={},opened=[];const link={href:url,dataset:{}};let click;const c=vm.createContext({URL,navigator:{userAgent:ua,maxTouchPoints:0},root:{contains:()=>true,addEventListener:(_,fn)=>click=fn},document:{hidden:false,addEventListener:(name,fn)=>listeners[name]=fn,removeEventListener:name=>delete listeners[name]},window:{location:{assign:value=>opened.push(value)},addEventListener:(name,fn)=>listeners[name]=fn,removeEventListener:name=>delete listeners[name]},setTimeout:fn=>{timers.set(1,fn);return 1;},clearTimeout:id=>timers.delete(id)});vm.runInContext(source,c);c.bindBilibiliAppLinks();return{c,timers,listeners,opened,click:event=>{let prevented=false;click({button:0,target:{closest:()=>link},preventDefault(){prevented=true;},stopPropagation(){},...event});if(!prevented&&/^(bilibili|intent):/.test(link.href))opened.push(link.href);}};}
test('Android intent preserves BV and page and provides encoded web fallback',()=>{const {c}=context('Android Chrome/140.0');const target=c.bilibiliPlaybackTarget(url);assert.match(target.app,/intent:\/\/video\/BV1xx411c7mD\?page=1/);assert.ok(target.app.includes(encodeURIComponent(url)));assert.ok(target.intent);});
test('iOS and iPad desktop mode use app routes; desktops and unrelated links stay on web',()=>{const {c}=context('iPhone');assert.match(c.bilibiliPlaybackTarget(url).app,/^bilibili:\/\/video\//);assert.ok(c.bilibiliPlaybackTarget(url,'Macintosh',5));assert.equal(c.bilibiliPlaybackTarget(url,'Windows',0),null);for(const link of ['https://bilibili.com.evil.test/video/BVabc','https://www.bilibili.com/','javascript:alert(1)'])assert.equal(c.bilibiliPlaybackTarget(link),null);assert.equal(c.bilibiliPlaybackTarget('https://www.bilibili.com/video/av123').app,'bilibili://video/123?page=0');});
test('visible tablet page never auto-navigates to web after an app launch',()=>{const s=context('Android MiuiBrowser/18.0');s.click();assert.equal(s.opened.length,1);assert.match(s.opened[0],/^bilibili:/);assert.equal(s.timers.size,0);assert.equal(s.c.document.hidden,false);});
test('modified clicks retain normal navigation',()=>{const s=context('iPhone');s.click({ctrlKey:true});assert.equal(s.opened.length,0);s.click();assert.equal(s.opened.length,1);assert.equal(s.timers.size,0);});
test('Xiaomi browser uses direct app links rather than Chrome intents, including desktop tablets',()=>{
 const {c}=context('Linux Android Chrome/140.0 XiaoMi/MiuiBrowser/18.0');
 assert.equal(c.bilibiliPlaybackTarget(url).intent,false);
 assert.match(c.bilibiliPlaybackTarget(url).app,/^bilibili:\/\/video/);
 assert.ok(c.bilibiliPlaybackTarget(url,'X11; Linux x86_64 Chrome/140.0',5,'Linux'));
 assert.equal(c.bilibiliPlaybackTarget(url,'X11; Linux x86_64 Chrome/140.0',0,'Linux'),null);
 assert.ok(c.bilibiliPlaybackTarget(url,'Masked UA',0,'Android'));
 assert.ok(c.bilibiliPlaybackTarget(url.replace('https:','http:')));
});
test('web P1/P2/P3 map to app page 0/1/2 on every supported route',()=>{
 const {c}=context('iPhone');
 for(const ua of ['iPhone','Android Chrome/140.0','Android Chrome/140.0 MiuiBrowser/18.0']){
  for(const [p,index] of [[null,0],['1',0],['2',1],['3',2]]){
   const web='https://www.bilibili.com/video/BV16cRhBsEDZ/'+(p?'?p='+p:'');
   const route=c.bilibiliPlaybackTarget(web,ua);
   assert.ok(route.app.includes('?page='+index));
   assert.equal(route.web,web);
  }
 }
});
