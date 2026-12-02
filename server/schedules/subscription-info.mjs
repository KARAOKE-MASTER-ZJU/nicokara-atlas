import {detectImportSource} from '@atlas/bilibili';
import {bilibili} from '../resources/search-runtime.mjs';
export async function resolveSubscriptionInfo(input,{read=bilibili.readSourcePage,signal}={}){
 const source=detectImportSource(input);
 if(!['favorite','season','series','uploader'].includes(source.kind))throw Error('订阅仅支持收藏夹、合集或 UP 主全部视频');
 const url='https://atlas.local/api/bilibili-source?'+new URLSearchParams({kind:source.kind,input:source.input,metadata:'1'});
 // Queue admission and rate-limit cooldowns can legitimately exceed 20s.
 // fetchUpstream bounds each actual network request to 15s instead.
 const response=await read(new Request(url,{signal})),body=await response.json();
 if(!response.ok)throw Object.assign(Error(body.message||'订阅来源信息解析失败'),{code:body.code,retryable:body.retryable,upstreamCode:body.upstreamCode});
 if(!body.sourceInfo?.title)throw Error('订阅来源信息缺少名称');
 return body.sourceInfo;
}
export async function markSubscriptionUnavailable(pool,row,error){
 const failure={code:'SOURCE_NOT_FOUND',message:error.message,upstreamCode:error.upstreamCode,detectedAt:new Date().toISOString()};
 await pool.query("UPDATE scheduled_tasks SET enabled=false,requested=false,config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text,'sourceUnavailable',$3::jsonb),updated_at=now() WHERE id=$1 AND kind='subscription' AND config->>'input'=$4",[row.id,error.message,JSON.stringify(failure),row.config.input]);
}
export async function refreshSubscriptionInfo(pool,row,{resolveInfo=resolveSubscriptionInfo}={}){
 try{
  const info=await resolveInfo(row.config.input);
  const previous=row.config.sourceInfo;
  if(!info.ownerName&&info.ownerId&&info.ownerId===previous?.ownerId){
   info.ownerName=previous.ownerName||'';
   if(info.kind==='uploader'&&info.ownerName)info.title=info.ownerName+' 的全部视频';
  }
  await pool.query("UPDATE scheduled_tasks SET config=(config-'sourceInfoError'-'sourceUnavailable'-'sourceInfoPending')||jsonb_build_object('sourceInfo',$2::jsonb),updated_at=now() WHERE id=$1 AND config->>'input'=$3",[row.id,JSON.stringify(info),row.config.input]);
  return {id:row.id,sourceInfo:info};
 }catch(error){
  if(error.code==='SOURCE_NOT_FOUND')await markSubscriptionUnavailable(pool,row,error);
  else await pool.query("UPDATE scheduled_tasks SET config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text),updated_at=now() WHERE id=$1 AND config->>'input'=$3",[row.id,error.message,row.config.input]);
  return {id:row.id,error:error.message,code:error.code};
 }
}
export async function refreshPendingSubscriptionInfo(pool,{refreshInfo=refreshSubscriptionInfo}={}){
 const row=(await pool.query("SELECT * FROM scheduled_tasks WHERE kind='subscription' AND config->>'sourceInfoPending'='true' ORDER BY updated_at,id LIMIT 1")).rows[0];
 if(!row)return false;
 await refreshInfo(pool,row);return true;
}
