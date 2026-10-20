import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,rename,stat,statfs} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {createPool} from './db/database.mjs';
import {vocalJobSchema,finishVocalItem,vocalEligible,canonicalVocalUrl} from './vocal/vocal-jobs.mjs';
import {fetchPublicAudio} from './vocal/vocal-audio.mjs';
import {vocalAudioDirectory,cleanupVocalAudio} from './vocal/vocal-files.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const work=process.env.VOCAL_WORK_DIR||'/var/lib/nicokara-vocal';
const python=process.env.VOCAL_PYTHON||'/opt/nicokara-vocal-test-20261011/env/bin/python';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function atomic(file,value){const temp=file+'.tmp';await writeFile(temp,JSON.stringify(value));await rename(temp,file);}
function execute(command,args,{signal,timeout=600000}={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{signal,stdio:['ignore','ignore','pipe']}),timer=setTimeout(()=>child.kill('SIGKILL'),timeout);let error='';
  child.stderr.on('data',chunk=>{error=(error+chunk).slice(-3000);});
  child.on('error',reject);child.on('close',code=>{clearTimeout(timer);code===0?resolve():reject(new Error(error||'下载失败，请稍后重试'));});
 });
}
function harmony(text){return /和[声聲]|ハモリ|コーラス|backing\s+vocals?|with\s+(?:chorus|harmon(?:y|ies))/i.test(String(text).replace(/(?:无|無|没有|不带|不含)[和聲声]+|(?:ハモリ|コーラス)(?:なし|無し|無)|(?:no|without)\s+(?:backing\s+vocals?|chorus|harmony)/gi,''));}
async function prepareAudio(item,signal){
 const url=canonicalVocalUrl(item.url);if(!url)throw new Error('不支持的视频链接');
 const directory=vocalAudioDirectory(work,url);await mkdir(directory,{recursive:true});
 const pointer=path.join(directory,'download-path.txt');
 let source;try{source=(await readFile(pointer,'utf8')).trim().split('\n').at(-1);if(!source.startsWith(directory+path.sep))throw new Error('Invalid audio path');await stat(source);}catch{source=null;}
 if(!source){
  const disk=await statfs(work);if(disk.bavail*disk.bsize<1024**3)throw new Error('服务器可用磁盘不足，请清理音频缓存后重试');
  const args=['-m','yt_dlp','--ignore-config','--no-playlist','--write-info-json','--socket-timeout','25','--retries','1','--fragment-retries','1','-f','bestaudio/best','-o',path.join(directory,'source.%(ext)s'),'--print-to-file','after_move:filepath',pointer];
  try{await execute(python,[...args,'--',url],{signal});}
  catch(error){
   signal.throwIfAborted();if(!/HTTP Error 412/.test(error.message))throw error;
   const info=await fetchPublicAudio(url,signal),infoFile=path.join(directory,'public-audio.json');await atomic(infoFile,info);
   await execute(python,[...args,'--load-info-json',infoFile],{signal});
  }
  source=(await readFile(pointer,'utf8')).trim().split('\n').at(-1);
 }
 if(!source.startsWith(directory+path.sep))throw new Error('下载路径异常');
 const info=JSON.parse(await readFile(path.join(directory,'source.info.json'),'utf8'));
 return {source,directory,duration:Number(info.duration)||0,needsReview:harmony([info.title,info.description].join(' '))||!Number(info.duration)||Number(info.duration)>720||Number(info.duration)<10};
}
class Model {
 constructor(){
  this.child=spawn(python,[path.join(root,'scripts/vocal-detect/try_panns.py'),'--stdin','--events','--stream','--threads','1','--output',path.join(work,'worker-report.json')],{stdio:['pipe','pipe','pipe']});
  this.failure=null;this.pending=null;
  readline.createInterface({input:this.child.stdout}).on('line',line=>{
   if(!line.startsWith('PANNSEVENT ')||!this.pending)return;
   try{const event=JSON.parse(line.slice(11));if(event.audio!==this.pending.source)return;
    if(event.type==='progress')this.pending.progress(event.seconds);
    if(event.type==='result'){const pending=this.pending;this.pending=null;pending.resolve(event);}
   }catch(error){this.fail(error);}
  });
  let tail='';this.child.stderr.on('data',chunk=>{tail=(tail+chunk).slice(-2000);});
  this.child.stdin.on('error',error=>this.fail(error));
  this.child.on('error',error=>this.fail(error));
  this.child.on('exit',code=>this.fail(new Error(tail||'检测模型已退出（'+code+'）')));
 }
 fail(error){this.failure=error;if(this.pending){this.pending.reject(error);this.pending=null;}}
 infer(source,progress,signal){
  if(this.failure)return Promise.reject(this.failure);
  return new Promise((resolve,reject)=>{
   this.pending={source,progress,resolve,reject};
   signal.addEventListener('abort',()=>{this.fail(new Error('任务已取消'));this.close();},{once:true});
   this.child.stdin.write(source+'\n');
  });
 }
 close(){this.child.stdin.end();this.child.kill();}
}
async function memoryAvailable(){const text=await readFile('/proc/meminfo','utf8');return Number(/^MemAvailable:\s+(\d+)/m.exec(text)?.[1]||0)/1024;}

export async function runVocalQueue(pool,{workDirectory=work,prepare=prepareAudio,memory=memoryAvailable,finish=finishVocalItem,modelFactory=()=>new Model(),signal}={}){
 const lease=await pool.connect();let model=null;
 try{
  if(!(await lease.query('SELECT pg_try_advisory_lock(742912) AS locked')).rows[0].locked)return;
  if(signal?.aborted)return;
  let job=(await pool.query("SELECT * FROM vocal_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1")).rows[0];
  if(!job)return;
  if(await memory()<1100){await pool.query("UPDATE vocal_jobs SET current_phase='memory-wait',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",[job.id]);return;}
  await pool.query("UPDATE vocal_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",[job.id]);
  while(true){
   if(signal?.aborted)return;
   job=(await pool.query('SELECT * FROM vocal_jobs WHERE id=$1',[job.id])).rows[0];if(job.status!=='running')return;
   if(job.completed>=job.items.length){await pool.query("UPDATE vocal_jobs SET status='completed',current_title=NULL,current_phase=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(items)",[job.id]);return;}
   const itemIndex=job.completed,item=job.items[itemIndex],started=Date.now(),controller=new AbortController();let checking=false,attemptStarted=false;
   const shutdown=()=>controller.abort();
   signal?.addEventListener('abort',shutdown,{once:true});
   if(signal?.aborted)shutdown();
   const cancellation=setInterval(async()=>{if(checking)return;checking=true;try{const row=(await pool.query('SELECT status FROM vocal_jobs WHERE id=$1',[job.id])).rows[0];if(row?.status!=='running')controller.abort();}catch{controller.abort();}finally{checking=false;}},2000);
   try{
    controller.signal.throwIfAborted();
    const library=(await pool.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
    const video=library?.videos.find(v=>v.id===item.videoId);
    if(!vocalEligible(video,item)||video.url!==item.url){await finish(pool,job,item,{mean:null,coverage:0},(Date.now()-started)/1000);continue;}
    if(job.current_attempts>=3){await finish(pool,job,item,{error:'检测多次被中断，已跳过；请手动核对'},0);continue;}
    await pool.query("UPDATE vocal_jobs SET current_attempts=current_attempts+1,current_title=$2,current_phase='download',current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND status='running'",[job.id,item.title]);
    attemptStarted=true;controller.signal.throwIfAborted();
    const audio=await prepare(item,controller.signal);controller.signal.throwIfAborted();
    let result;
    if(audio.needsReview)result={mean:null,coverage:0};
    else{
      await pool.query("UPDATE vocal_jobs SET current_phase='inference',current_duration=$2,updated_at=now() WHERE id=$1 AND status='running'",[job.id,audio.duration]);
      model??=modelFactory();let updating=false;
      result=await model.infer(audio.source,seconds=>{if(updating)return;updating=true;pool.query("UPDATE vocal_jobs SET current_seconds=$2,updated_at=now() WHERE id=$1 AND status='running' AND completed=$3",[job.id,seconds,job.completed]).catch(()=>{}).finally(()=>updating=false);},controller.signal);
    }
    if(result.durationSeconds&&audio.duration&&result.durationSeconds<audio.duration*.9)result={...result,mean:null,coverage:0};
    controller.signal.throwIfAborted();await finish(pool,job,item,result,(Date.now()-started)/1000);
   }catch(error){
    if(controller.signal.aborted)return;
    if(model?.failure){model.close();model=null;}
    await finish(pool,job,item,{error:String(error.message).slice(-400)},(Date.now()-started)/1000);
   }finally{
    clearInterval(cancellation);
    signal?.removeEventListener('abort',shutdown);
    // Graceful service restarts do not consume the crash retry budget. The
    // cursor guard prevents refunding an attempt belonging to the next item.
    if(signal?.aborted&&attemptStarted)await pool.query("UPDATE vocal_jobs SET current_attempts=GREATEST(current_attempts-1,0),current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND completed=$2 AND status='running'",[job.id,job.completed]);
    if(canonicalVocalUrl(item.url))await cleanupVocalAudio(workDirectory,item.url);
   }
  }
 }finally{model?.close();await lease.query('SELECT pg_advisory_unlock(742912)').catch(()=>{});lease.release();}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const shutdown=new AbortController();
 for(const name of ['SIGTERM','SIGINT'])process.once(name,()=>shutdown.abort());
 await mkdir(work,{recursive:true});const pool=createPool();await pool.query(vocalJobSchema);
 while(!shutdown.signal.aborted){try{await runVocalQueue(pool,{signal:shutdown.signal});}catch(error){console.error('Vocal worker:',error.message);}if(!shutdown.signal.aborted)await sleep(5000);}
 await pool.end();
}
