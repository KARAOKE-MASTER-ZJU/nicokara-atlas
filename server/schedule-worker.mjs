import {createPool} from './db/database.mjs';
import {scheduleSchema} from './schedules/schedules.mjs';
import {createScheduleDispatcher} from './schedules/schedule-runner.mjs';
const pool=createPool(),lock=await pool.connect();
await pool.query(scheduleSchema);
if(!(await lock.query('SELECT pg_try_advisory_lock(742950) AS locked')).rows[0].locked)throw Error('Scheduler already running');
lock.on('error',()=>process.exit(1));
await pool.query("UPDATE scheduled_tasks SET last_status='failed',last_result='{\"summary\":\"服务重启中断了本次触发，可立即执行重试。\"}' WHERE last_status='running'");
let stopping=false;
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{stopping=true;});
console.log('Scheduled task worker ready');
const dispatcher=createScheduleDispatcher(pool);
while(!stopping){
 try{const worked=await dispatcher.tick();if(worked)continue;}catch(error){
  // A lost result write must not leave a claimed task running forever.
  // systemd restarts the worker; startup marks interrupted claims retryable.
  console.error('Schedule tick:',error.message);process.exit(1);
 }
 await new Promise(resolve=>setTimeout(resolve,10000));
}
await dispatcher.drain();await lock.query('SELECT pg_advisory_unlock(742950)');lock.release();await pool.end();
