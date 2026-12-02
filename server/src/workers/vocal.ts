import {mkdir} from 'node:fs/promises';
import {createPool} from '../db/database.js';
import {work} from '../domains/vocal/config.js';
import * as repository from '../domains/vocal/repository.js';
import {runVocalQueue} from '../domains/vocal/runner.js';

const sleep=(ms: number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

export async function startVocalWorker(){
 const shutdown=new AbortController();
 for(const name of ['SIGTERM','SIGINT'] as const)process.once(name,()=>shutdown.abort());
 await mkdir(work,{recursive:true});const pool=createPool();await repository.ensureVocalSchema(pool);
 while(!shutdown.signal.aborted){try{await runVocalQueue(pool,{signal:shutdown.signal});}catch(error){console.error('Vocal worker:',(error as Error).message);}if(!shutdown.signal.aborted)await sleep(5000);}
 await pool.end();
}
