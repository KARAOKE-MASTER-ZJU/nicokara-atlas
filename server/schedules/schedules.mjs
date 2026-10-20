import {randomUUID} from 'node:crypto';
import {transaction} from '../db/database.mjs';
import {recordActivity} from '../accounts/audit.mjs';
import {detectImportSource,parseImportSource} from '../../worker/source-import.mjs';
import {resolveSubscriptionInfo} from './subscription-info.mjs';

export const scheduleSchema=`CREATE TABLE IF NOT EXISTS scheduled_tasks (
 id text PRIMARY KEY,name text NOT NULL,kind text NOT NULL,config jsonb NOT NULL,
 enabled boolean NOT NULL DEFAULT true,actor jsonb,next_run_at timestamptz NOT NULL,
 requested boolean NOT NULL DEFAULT false,last_run_at timestamptz,last_status text,
 last_result jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(next_run_at) WHERE enabled;
 CREATE TABLE IF NOT EXISTS schedule_settings (key text PRIMARY KEY);
 ALTER TABLE schedule_settings ADD COLUMN IF NOT EXISTS value jsonb;`;
const invalid=message=>Object.assign(Error(message),{status:400});
export function validateSchedule(input){
 if(!input||typeof input!=='object')throw invalid('定时任务格式不正确');
 const {kind}=input;
 if(!['scan','metadata','subscription'].includes(kind))throw invalid('请选择任务类型');
 const name=typeof input.name==='string'?input.name.trim():'';
 if(!name||name.length>80||/[\u0000-\u001f]/.test(name))throw invalid('任务名称应为 1 到 80 个字符');
 const cfg=input.config||{},cadence=cfg.cadence;
 if(!['daily','weekly'].includes(cadence))throw invalid('请选择每天或每周执行');
 const time=cfg.time||'00:00';
 if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw invalid('执行时间格式不正确');
 const weekday=cfg.weekday??1;
 if(!Number.isInteger(weekday)||weekday<0||weekday>6)throw invalid('请选择星期');
 const config={cadence,time,weekday};
 if(kind==='metadata'){
  if(!['bandori','llfans','fuji'].includes(cfg.source))throw invalid('请选择已有元数据来源');
  config.source=cfg.source;
 }
 if(kind==='subscription'){
  if(typeof cfg.input!=='string'||cfg.input.length>2000)throw invalid('请输入收藏夹、合集、UP 主空间链接或 UID');
  let source;try{source=detectImportSource(cfg.input.trim());parseImportSource(source.kind,source.input);}catch(error){throw invalid(error.message);}
  if(!['favorite','season','series','uploader'].includes(source.kind))throw invalid('订阅仅支持 Bilibili 收藏夹、合集或 UP 主全部视频');
  config.input=source.input;config.sourceKind=source.kind;
 }
 return {name,kind,config};
}
// All calendar times are Beijing time; execution hosts may use a different zone.
export function nextScheduleTime(config,after=new Date()){
 const now=new Date(after).getTime();
 if(!Number.isFinite(now))throw Error('Invalid schedule date');
 const local=new Date(now+8*3600000);
 if(config.cadence==='hourly'){
  local.setUTCMinutes(0,0,0);local.setUTCHours(local.getUTCHours()+1);
 }else{
  const [hour,minute]=config.time.split(':').map(Number);
  local.setUTCHours(hour,minute,0,0);
  if(config.cadence==='weekly')local.setUTCDate(local.getUTCDate()+(config.weekday-local.getUTCDay()+7)%7);
  if(local.getTime()-8*3600000<=now)local.setUTCDate(local.getUTCDate()+(config.cadence==='weekly'?7:1));
 }
 return new Date(local.getTime()-8*3600000).toISOString();
}
export const publicSchedule=({actor,requested,...row})=>row;
export async function listSchedules(pool){return {tasks:(await pool.query('SELECT * FROM scheduled_tasks ORDER BY created_at,id')).rows.map(publicSchedule),subscriptionTiming:(await pool.query("SELECT value FROM schedule_settings WHERE key='subscription-frequency'")).rows[0]?.value||{cadence:'daily',time:'05:00',weekday:1}};}
export async function saveSchedule(pool,input,actor,{resolveInfo=resolveSubscriptionInfo}={}){
 if(input?.sharedTiming===true){
  if(input.kind!=='subscription')throw invalid('统一时间仅适用于收藏集订阅');
  const checked=validateSchedule({name:'订阅收藏集更新',kind:'metadata',config:{...input.config,source:'fuji'}}).config;
  const config={cadence:checked.cadence,time:checked.time,weekday:checked.weekday};
  return transaction(pool,async client=>{await client.query('SELECT pg_advisory_xact_lock(742951)');await setSubscriptionTiming(client,config);await recordActivity(client,actor,'schedule.subscription-timing',{config});return {success:true,config};});
 }
 const value=validateSchedule(input);
 if(!input.id&&value.kind!=='subscription')throw invalid('资源扫描和数据库更新为固定任务，请编辑已有配置');
 if(input.id!=null&&(typeof input.id!=='string'||input.id.length>100))throw invalid('任务 ID 无效');
 if(value.kind==='subscription'){
  // Keep interactive saves inside the client request budget. Scheduled refreshes
  // have no whole-operation deadline and can wait through normal cooldowns.
  try{value.config.sourceInfo=await resolveInfo(value.config.input,{signal:AbortSignal.timeout(12000)});}catch(error){if(error.code==='SOURCE_NOT_FOUND')throw invalid(error.message);value.config.sourceInfoError=error.message;}
 }
 return transaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742951)');
  if(value.kind==='subscription'){
   const common=(await client.query("SELECT value FROM schedule_settings WHERE key='subscription-frequency'")).rows[0]?.value||{cadence:'daily',time:'05:00',weekday:1};
   Object.assign(value.config,common);
  }
  const id=input.id||randomUUID();let row;
  if(input.id){
   const old=(await client.query('SELECT * FROM scheduled_tasks WHERE id=$1 FOR UPDATE',[id])).rows[0];
   if(!old)throw Object.assign(Error('定时任务不存在'),{status:404});
   if(old.kind!==value.kind||(old.kind==='metadata'&&old.config.source!==value.config.source))throw invalid('固定任务类型和更新来源不能修改');
   if(['running','submitted'].includes(old.last_status))throw Object.assign(Error('请等待本次执行结束后再编辑任务'),{status:409});
   if(old.config.input===value.config.input&&!value.config.sourceInfo&&old.config.sourceInfo)value.config.sourceInfo=old.config.sourceInfo;
   row=(await client.query('UPDATE scheduled_tasks SET name=$2,kind=$3,config=$4,actor=$5,next_run_at=$6,updated_at=now() WHERE id=$1 RETURNING *',[id,value.name,value.kind,JSON.stringify(value.config),JSON.stringify(actor),nextScheduleTime(value.config)])).rows[0];
  }else{
   if(Number((await client.query('SELECT count(*) AS count FROM scheduled_tasks')).rows[0].count)>=100)throw invalid('最多配置 100 个定时任务');
   const enabled=(await client.query("SELECT value FROM schedule_settings WHERE key='subscription-enabled'")).rows[0]?.value!==false;
   row=(await client.query('INSERT INTO scheduled_tasks(id,name,kind,config,actor,next_run_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[id,value.name,value.kind,JSON.stringify(value.config),JSON.stringify(actor),nextScheduleTime(value.config),enabled])).rows[0];
  }
  await recordActivity(client,actor,'schedule.save',{id,...value});return publicSchedule(row);
 });
}
export async function controlSchedule(pool,input,actor){
 if(input.scope==='subscriptions'){
  if(!['enable','disable','run'].includes(input.action))throw invalid('收藏集统一操作无效');
  return transaction(pool,async client=>{
   await client.query('SELECT pg_advisory_xact_lock(742951)');
   const common=(await client.query("SELECT value FROM schedule_settings WHERE key='subscription-frequency'")).rows[0]?.value||{cadence:'daily',time:'05:00',weekday:1};
   const rows=input.action==='run'?
    (await client.query("UPDATE scheduled_tasks SET requested=true,actor=$1,updated_at=now() WHERE kind='subscription' AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING id",[JSON.stringify(actor)])).rows:
    (await client.query("UPDATE scheduled_tasks SET enabled=$1,requested=false,next_run_at=$2,actor=$3,updated_at=now() WHERE kind='subscription'"+(input.action==='enable'?" AND NOT (config ? 'sourceUnavailable')":"")+" RETURNING id",[input.action==='enable',nextScheduleTime(common),JSON.stringify(actor)])).rows;
   if(input.action!=='run')await client.query("INSERT INTO schedule_settings(key,value) VALUES('subscription-enabled',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(input.action==='enable')]);
   await recordActivity(client,actor,'schedule.subscriptions.'+input.action,{count:rows.length});return {success:true,count:rows.length};
  });
 }
 if(typeof input.id!=='string'||!input.id||input.id.length>100)throw invalid('任务 ID 无效');
 if(!['enable','disable','run','delete'].includes(input.action))throw invalid('操作无效');
 return transaction(pool,async client=>{
  const row=(await client.query('SELECT * FROM scheduled_tasks WHERE id=$1 FOR UPDATE',[input.id])).rows[0];
  if(!row)throw Object.assign(Error('定时任务不存在'),{status:404});
  if(row.config.sourceUnavailable&&['enable','run'].includes(input.action))throw invalid('来源已失效，请移除该订阅或更换来源链接。');
  if(input.action==='delete'&&row.kind!=='subscription')throw invalid('固定任务不可删除，可暂停或编辑执行时间');
  if(['run','delete'].includes(input.action)&&['running','submitted'].includes(row.last_status))throw Object.assign(Error('本次任务仍在执行，请稍后操作'),{status:409});
  if(input.action==='delete')await client.query('DELETE FROM scheduled_tasks WHERE id=$1',[row.id]);
  else if(input.action==='run')await client.query('UPDATE scheduled_tasks SET requested=true,actor=$2,updated_at=now() WHERE id=$1',[row.id,JSON.stringify(actor)]);
  else await client.query('UPDATE scheduled_tasks SET enabled=$2,requested=false,next_run_at=$3,actor=$4,updated_at=now() WHERE id=$1',[row.id,input.action==='enable',nextScheduleTime(row.config),JSON.stringify(actor)]);
  await recordActivity(client,actor,'schedule.'+input.action,{id:row.id});return {success:true};
 });
}
export async function seedMetadataSchedules(pool){
 return transaction(pool,async client=>{
 await client.query('SELECT pg_advisory_xact_lock(742951)');
 const common=(await client.query("SELECT value FROM schedule_settings WHERE key='subscription-frequency'")).rows[0]?.value||{cadence:'daily',time:'05:00',weekday:1};
 await setSubscriptionTiming(client,common);
 await client.query("UPDATE scheduled_tasks SET name='BanG Dream! 歌曲数据库同步',updated_at=now() WHERE kind='metadata' AND config->>'source'='bandori' AND name='BanG Dream! 数据库更新'");
 for(const [source,name,weekday] of [['bandori','BanG Dream! 歌曲数据库同步',1],['llfans','Love Live! 数据库更新',2],['fuji','偶像大师数据库更新',3]]){
  const config={source,cadence:'weekly',weekday,time:'05:00'};
  await client.query("INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at) SELECT $1,$2,'metadata',$3,$4 WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='metadata' AND config->>'source'=$5) ON CONFLICT DO NOTHING",['default-'+source,name,JSON.stringify(config),nextScheduleTime(config),source]);
 }
 const config={cadence:'weekly',weekday:0,time:'05:00'};
 await client.query("INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at,enabled) SELECT 'default-scan','资源有效性扫描','scan',$1,$2,false WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='scan') ON CONFLICT DO NOTHING",[JSON.stringify(config),nextScheduleTime(config)]);
 const migrated=(await client.query("SELECT key FROM schedule_settings WHERE key='unified-0500-v1'")).rows.length;
 if(!migrated){
  const tasks=(await client.query('SELECT id,config FROM scheduled_tasks FOR UPDATE')).rows;
  for(const task of tasks){const config={...task.config,time:'05:00',cadence:task.config.cadence==='hourly'?'daily':task.config.cadence};await client.query('UPDATE scheduled_tasks SET config=$2,next_run_at=$3,updated_at=now() WHERE id=$1',[task.id,JSON.stringify(config),nextScheduleTime(config)]);}
  await setSubscriptionTiming(client,{...common,time:'05:00',cadence:common.cadence==='hourly'?'daily':common.cadence});
  await client.query("INSERT INTO schedule_settings(key) VALUES('unified-0500-v1') ON CONFLICT DO NOTHING");
 }
 });
}
async function setSubscriptionTiming(client,config){
 await client.query("INSERT INTO schedule_settings(key,value) VALUES('subscription-frequency',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(config)]);
 await client.query("UPDATE scheduled_tasks SET config=config||$1::jsonb,next_run_at=$2,updated_at=now() WHERE kind='subscription' AND (config->>'cadence' IS DISTINCT FROM $1::jsonb->>'cadence' OR config->>'time' IS DISTINCT FROM $1::jsonb->>'time' OR config->>'weekday' IS DISTINCT FROM $1::jsonb->>'weekday')",[JSON.stringify(config),nextScheduleTime(config)]);
}
