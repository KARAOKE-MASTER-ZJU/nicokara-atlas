import {spawn} from 'node:child_process';
import {createResourceCheck,checkIdentity} from './resource-check.mjs';
import {createImportJob} from './import-jobs.mjs';
import {nextScheduleTime} from './schedules.mjs';
import {resourceUnavailable} from './resource-status.mjs';
import {refreshSubscriptionInfo} from './subscription-info.mjs';

const metadataScripts={bandori:'bandori-server-update.mjs',llfans:'llfans-server-update.mjs',fuji:'fuji-server-update.mjs'};
export async function runScheduledTask(pool,task,{runMetadata=executeMetadata}={}){
 const actor=task.actor||{id:'scheduler',username:'系统定时任务',kind:'system'};
 if(task.kind==='metadata'){
  const result=await runMetadata(task.config.source);
  return {status:'completed',...(result||{summary:'来源更新完成，结果已保存到曲库。'})};
 }
 if(task.kind==='subscription'){
  await refreshSubscriptionInfo(pool,task);
  const job=await createImportJob(pool,{kind:task.config.sourceKind,input:task.config.input},actor);
  return {status:'submitted',summary:'已加入链接录入队列；匹配不确定的资源进入待手动核对。',jobIds:[job.id],queue:'resource'};
 }
 const data=(await pool.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
 const ids=(data?.videos||[]).filter(v=>!resourceUnavailable(v)&&checkIdentity(v.url)).map(v=>v.id);
 if(!ids.length)return {status:'completed',summary:'曲库中暂无可检查的 Bilibili 资源。'};
 const jobIds=[];
 for(let start=0;start<ids.length;start+=20000){const job=await createResourceCheck(pool,ids.slice(start,start+20000),actor);jobIds.push(job.id);}
 return {status:'submitted',summary:`已提交 ${ids.length} 个资源到检查队列，检测可用性并更新权重。`,jobIds:[...new Set(jobIds)],queue:'check'};
}
export function executeMetadata(source){
 const script=metadataScripts[source];if(!script)throw Error('未知元数据来源');
 return new Promise((resolve,reject)=>{
  let output='';
  const child=spawn(process.execPath,['scripts/metadata/'+script],{stdio:['ignore','pipe','inherit'],env:{...process.env,BANDORI_OUTPUT_ROOT:process.env.BANDORI_OUTPUT_ROOT||'/var/lib/nicokara-atlas/metadata',LLFANS_OUT:process.env.LLFANS_OUT||'/var/lib/nicokara-atlas/metadata/llfans',FUJI_OUT:process.env.FUJI_OUT||'/var/lib/nicokara-atlas/metadata/idolmaster-originals'}});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{process.stdout.write(chunk);output=(output+chunk).slice(-2*1024*1024);});
  const timeout=setTimeout(()=>{child.kill('SIGTERM');reject(Error('来源更新超时，请检查来源后重试'));},4*3600000);
  child.on('error',error=>{clearTimeout(timeout);reject(error);});
  child.on('close',code=>{clearTimeout(timeout);if(code!==0){reject(Error('来源更新失败，本次未完成全部同步；请稍后重试。'));return;}try{resolve(metadataUpdateResult(output));}catch(error){reject(error);}});
 });
}
export function metadataUpdateResult(output){
 const reports=[];
 for(const line of output.split('\n')){try{const value=JSON.parse(line);for(const key of ['libraryImport','songLibraryImport','coverLibraryImport'])if(value[key])reports.push(value[key]);}catch{/* Progress lines are not reports. */}}
 if(!reports.length)throw Error('数据库更新未返回导入统计，请检查运行报告。');
 const sum=key=>reports.reduce((total,report)=>total+((key==='updatedTracks'||key==='updatedVersions')&&report.changed===false?0:Number(report[key])||0),0);
 const stats={addedTracks:sum('addedTracks'),updatedTracks:sum('updatedTracks'),addedVersions:sum('addedVersions'),updatedVersions:sum('updatedVersions'),pendingReviews:sum('pendingReviews'),searchSongs:reports.reduce((n,r)=>n+(r.resourceSearch?.songs||0),0)};
 return {summary:`新增 ${stats.addedTracks} 首歌曲，更新 ${stats.updatedTracks} 首；新增 ${stats.addedVersions} 个演唱版本，更新 ${stats.updatedVersions} 个。${stats.pendingReviews?'待核对 '+stats.pendingReviews+' 项。':''}${stats.searchSongs?'已自动将 '+stats.searchSongs+' 首新歌加入资源搜索队列。':'本次没有新歌，无需搜索资源。'}`,stats};
}
export async function refreshSubmittedSchedules(pool){
 const pending=(await pool.query("SELECT * FROM scheduled_tasks WHERE last_status='submitted'")).rows;
 for(const task of pending){
  const ids=task.last_result?.jobIds;if(!ids?.length)continue;
  const table=task.last_result.queue==='check'?'resource_check_jobs':'resource_search_jobs';
  const jobs=(await pool.query(`SELECT status FROM ${table} WHERE id=ANY($1::text[])`,[ids])).rows;
  if(jobs.some(j=>['queued','running','paused'].includes(j.status)))continue;
  const cancelled=jobs.some(j=>j.status==='cancelled');
  const result={...task.last_result,summary:cancelled?'本次后台任务已中断。':jobs.length===ids.length?'本次后台任务已结束，具体处理结果见上方任务记录。':'本次后台任务记录已清理。'};
  await pool.query('UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1 AND last_status=\'submitted\'',[task.id,cancelled?'cancelled':'completed',JSON.stringify(result)]);
 }
}
export async function scheduleTick(pool,{runTask=runScheduledTask}={}){
 await refreshSubmittedSchedules(pool);
 const row=(await pool.query("SELECT * FROM scheduled_tasks WHERE (requested OR (enabled AND next_run_at<=now())) AND COALESCE(last_status,'') NOT IN ('running','submitted') ORDER BY requested DESC,next_run_at,id LIMIT 1")).rows[0];
 if(!row)return false;
 // Worker owns a process-wide advisory lock; API actions lock this row independently.
 const claimed=(await pool.query("UPDATE scheduled_tasks SET requested=false,last_status='running',last_run_at=now(),last_result=NULL,next_run_at=$2,updated_at=now() WHERE id=$1 AND (requested OR (enabled AND next_run_at<=now())) AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING *",[row.id,nextScheduleTime(row.config)])).rows[0];
 if(!claimed)return false;
 let result;try{result=await runTask(pool,claimed);}catch(error){console.error('Scheduled task failed:',claimed.id,error.message);result={status:'failed',summary:'执行失败，请检查来源或网络后重试。'};}
 await pool.query('UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1',[claimed.id,result.status,JSON.stringify(result)]);
 return true;
}
