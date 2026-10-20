import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const flush = () => new Promise(resolve => setImmediate(resolve));
function setup(poll) {
  let next=0, active=false, enabled=true;
  const timers=new Map(),listeners=new Map();
  const visibility={hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  const context=vm.createContext({document:visibility,setTimeout:(fn,ms)=>{timers.set(++next,{fn,ms});return next;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(readFileSync('src/app/tasks/task-poller.js','utf8'),context);
  const poller=context.createTaskPoller({poll,active:()=>active,enabled:()=>enabled});
  return {poller,timers,listeners,visibility,setActive:value=>{active=value;poller.reschedule();},setEnabled:value=>enabled=value,
    async fire(){const [id,timer]=timers.entries().next().value;timers.delete(id);await timer.fn();}};
}
test('idle queues poll less often, active work immediately restores fast polling, and hidden pages stop requests',async()=>{
  let calls=0;const s=setup(async()=>calls++);await flush();
  assert.equal(calls,1);assert.equal([...s.timers.values()][0].ms,30000);
  s.setActive(true);assert.equal([...s.timers.values()][0].ms,3000);await s.fire();assert.equal(calls,2);
  s.visibility.hidden=true;s.listeners.get('visibilitychange')();assert.equal(s.timers.size,0);
  await s.poller.refresh();assert.equal(calls,2);
  s.visibility.hidden=false;s.listeners.get('visibilitychange')();await flush();assert.equal(calls,3);
  s.setEnabled(false);await s.fire();assert.equal(calls,3);
  s.poller.stop();assert.equal(s.timers.size,0);assert.equal(s.listeners.size,0);
});
test('visibility changes cannot overlap slow requests; failures retry and stopping prevents further work',async()=>{
  let calls=0,release;const pending=new Promise(resolve=>release=resolve);
  const s=setup(async()=>{calls++;if(calls===1)await pending;else throw Error('offline');});
  await s.poller.refresh();assert.equal(calls,1);
  s.visibility.hidden=true;s.listeners.get('visibilitychange')();release();await flush();assert.equal(s.timers.size,0);
  s.visibility.hidden=false;s.listeners.get('visibilitychange')();await flush();assert.equal(calls,2);assert.equal(s.timers.size,1);
  await s.fire();assert.equal(calls,3);s.poller.stop();await s.poller.refresh();assert.equal(calls,3);
});
