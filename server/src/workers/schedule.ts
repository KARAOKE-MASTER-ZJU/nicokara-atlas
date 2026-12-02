import * as repository from '../domains/schedules/repository.js';
import {createPool} from '../db/database.js';
import {createScheduleDispatcher} from '../domains/schedules/dispatcher.js';
const pool=createPool(),lock=await pool.connect();
await repository.ensureScheduleSchema(pool);
if(!(await repository.tryRunnerLock(lock)).rows[0].locked)throw Error('Scheduler already running');
lock.on('error',()=>process.exit(1));
await repository.recoverInterruptedTasks(pool);
let stopping=false;
for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>{stopping=true;});
console.log('Scheduled task worker ready');
const dispatcher=createScheduleDispatcher(pool);
while(!stopping){
 try{const worked=await dispatcher.tick();if(worked)continue;}catch(error){
  // A lost result write must not leave a claimed task running forever.
  // systemd restarts the worker; startup marks interrupted claims retryable.
  console.error('Schedule tick:',(error as Error).message);process.exit(1);
 }
 await new Promise<void>(resolve=>setTimeout(resolve,10000));
}
await dispatcher.drain();await repository.releaseRunnerLock(lock);lock.release();await pool.end();
