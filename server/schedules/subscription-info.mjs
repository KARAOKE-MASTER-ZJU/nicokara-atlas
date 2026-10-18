import {detectImportSource,readSourcePage} from '../../worker/source-import.mjs';
export async function resolveSubscriptionInfo(input,{read=readSourcePage}={}){
 const source=detectImportSource(input);
 if(!['favorite','season','series'].includes(source.kind))throw Error('订阅仅支持收藏夹或合集');
 const url='https://atlas.local/api/bilibili-source?'+new URLSearchParams({kind:source.kind,input:source.input,metadata:'1'});
 const response=await read(new Request(url,{signal:AbortSignal.timeout(20000)})),body=await response.json();
 if(!response.ok)throw Error(body.message||'收藏集信息解析失败');
 if(!body.sourceInfo?.title)throw Error('收藏集信息缺少名称');
 return body.sourceInfo;
}
export async function refreshSubscriptionInfo(pool,row){
 try{
  const info=await resolveSubscriptionInfo(row.config.input);
  await pool.query("UPDATE scheduled_tasks SET config=(config-'sourceInfoError')||jsonb_build_object('sourceInfo',$2::jsonb),updated_at=now() WHERE id=$1 AND config->>'input'=$3",[row.id,JSON.stringify(info),row.config.input]);
  return {id:row.id,sourceInfo:info};
 }catch(error){await pool.query("UPDATE scheduled_tasks SET config=config||jsonb_build_object('sourceInfoError',$2::text),updated_at=now() WHERE id=$1 AND config->>'input'=$3",[row.id,error.message,row.config.input]);return {id:row.id,error:error.message};}
}
