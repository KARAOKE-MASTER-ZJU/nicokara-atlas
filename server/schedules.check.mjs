import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSchedule,nextScheduleTime,saveSchedule,controlSchedule} from './schedules.mjs';
import {runScheduledTask} from './schedule-runner.mjs';
import {createApi} from './api.mjs';
test('Beijing schedule boundaries roll strictly into the future',()=>{
 assert.equal(nextScheduleTime({cadence:'daily',time:'00:00'},'2026-10-12T15:59:59Z'),'2026-10-12T16:00:00.000Z');
 assert.equal(nextScheduleTime({cadence:'daily',time:'00:00'},'2026-10-12T16:00:00Z'),'2026-10-13T16:00:00.000Z');
 assert.equal(nextScheduleTime({cadence:'weekly',time:'00:00',weekday:1},'2026-10-11T16:00:00Z'),'2026-10-18T16:00:00.000Z');
 assert.equal(nextScheduleTime({cadence:'weekly',time:'03:30',weekday:3},'2026-10-12T00:00:00Z'),'2026-10-13T19:30:00.000Z');
 assert.equal(nextScheduleTime({cadence:'hourly'},'2026-12-31T15:59:59Z'),'2026-12-31T16:00:00.000Z');
});
test('shared subscription timing updates the shared setting and every subscription together',async()=>{
 const queries=[],client={query:async(sql,values)=>{queries.push({sql,values});return {rows:[]};},release(){}};
 const result=await saveSchedule({connect:async()=>client},{kind:'subscription',sharedTiming:true,config:{cadence:'daily',time:'04:30',weekday:1}},{id:'test'});
 assert.deepEqual(result.config,{cadence:'daily',time:'04:30',weekday:1});
 assert(queries.some(q=>q.sql.startsWith('INSERT INTO schedule_settings')));
 const update=queries.find(q=>q.sql.startsWith('UPDATE scheduled_tasks'));assert(update.sql.includes("kind='subscription'"));assert.equal(JSON.parse(update.values[0]).time,'04:30');
 await assert.rejects(saveSchedule({connect:async()=>client},{kind:'subscription',sharedTiming:true,config:{cadence:'daily',time:'24:00'}},{id:'test'}),/时间/);
});
test('subscription pause and update act on the whole group without affecting fixed tasks',async()=>{
 const queries=[],client={query:async(sql,values)=>{queries.push({sql,values});return {rows:sql.startsWith('UPDATE scheduled_tasks')?[{id:'one'},{id:'two'}]:[]};},release(){}};
 const pool={connect:async()=>client};
 const paused=await controlSchedule(pool,{scope:'subscriptions',action:'disable'},{id:'test'});assert.equal(paused.count,2);
 assert(queries.find(q=>q.sql.startsWith('UPDATE scheduled_tasks')).sql.includes("kind='subscription'"));
 assert(queries.some(q=>q.sql.includes('subscription-enabled')&&q.values[0]==='false'));
 queries.length=0;const updated=await controlSchedule(pool,{scope:'subscriptions',action:'run'},{id:'test'});assert.equal(updated.count,2);
 assert(queries.find(q=>q.sql.startsWith('UPDATE scheduled_tasks')).sql.includes("NOT IN ('running','submitted')"));
 assert(!queries.some(q=>q.sql.includes('subscription-enabled')));
});
test('only supported sources and valid schedules can be saved',()=>{
 const base={name:'test',kind:'metadata',config:{cadence:'weekly',time:'04:00',weekday:3,source:'fuji'}};
 assert.equal(validateSchedule(base).config.source,'fuji');
 for(const config of [{source:'arbitrary-file'},{cadence:'never'},{time:'24:00'},{weekday:7}])assert.throws(()=>validateSchedule({...base,config:{...base.config,...config}}));
 assert.throws(()=>validateSchedule({...base,kind:'subscription',config:{...base.config,input:'https://evil.example/video/BV1fpv6BaEHD/'}}));
 assert.throws(()=>validateSchedule({...base,kind:'subscription',config:{...base.config,input:'https://www.bilibili.com/video/BV1fpv6BaEHD/'}}));
 assert.equal(validateSchedule({...base,kind:'subscription',config:{...base.config,input:'https://space.bilibili.com/123/favlist?fid=456'}}).config.sourceKind,'favorite');
});
test('metadata uses allowlisted executor; scans ignore unsupported URLs',async()=>{
 let source;const result=await runScheduledTask(null,{kind:'metadata',config:{source:'llfans'}},{runMetadata:async value=>{source=value;}});
 assert.equal(source,'llfans');assert.equal(result.status,'completed');
 const empty=await runScheduledTask({query:async()=>({rows:[{data:{videos:[{id:'x',url:'https://example.com'}]}}]})},{kind:'scan'});
 assert.equal(empty.status,'completed');assert.match(empty.summary,/暂无/);
 const unavailable=await runScheduledTask({query:async()=>({rows:[{data:{videos:[{id:'x',url:'https://www.bilibili.com/video/BV1fpv6BaEHD/',available:false}]}}]})},{kind:'scan'});
 assert.equal(unavailable.status,'completed');assert.match(unavailable.summary,/暂无/);
});
test('schedule API requires login and rejects cross-site mutation',async()=>{
 const api=createApi({query:async()=>({rows:[]})});
 for(const method of ['GET','POST'])assert.equal((await api(new Request('https://atlas.test/api/schedules',{method,...(method==='POST'?{headers:{'Content-Type':'application/json'},body:'{}'}:{})}))).status,401);
 assert.equal((await api(new Request('https://atlas.test/api/schedules',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:'{}'}))).status,403);
});
