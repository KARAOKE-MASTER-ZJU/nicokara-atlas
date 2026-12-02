import type {Pool} from 'pg';
import {abortableSleep, parseImportSource} from '@atlas/bilibili';
import type {BilibiliFailure, CollectionResult, SourceInput, SourcePage} from '@atlas/bilibili';
import {transaction} from '../../db/database.js';
import * as libraryRepository from '../library/task-repository.js';
import {importItem, importManualItem} from './import-service.js';
import {importItemFingerprint, importSourceKey} from './import-incremental.js';
import * as repository from './import-repository.js';
import type {ImportCursor, ImportJob, JobFailure} from './model.js';
import * as searchRepository from './search-repository.js';
import {fetchBilibili} from './search-runtime.js';

export async function readImportRequest<T>(path: string,signal: AbortSignal,{wait=abortableSleep,fetcher=fetchBilibili}={}){
 for(let attempt=1;attempt<=3;attempt++){
  signal.throwIfAborted();
  try{
   const response=(await fetcher(new Request('http://127.0.0.1'+path,{signal}),{waitUntil(p){p.catch(()=>{});}}))!;
   signal.throwIfAborted();const body=await response.json() as BilibiliFailure;
   if(!response.ok)throw Object.assign(Error(body.message||'读取失败'),{retryable:body.retryable??(response.status>=500||response.status===429),code:body.code,upstreamCode:body.upstreamCode,httpStatus:body.httpStatus,stage:body.stage});
   return body as T;
  }catch(cause){const error=cause as JobFailure;signal.throwIfAborted();error.attempts=attempt;if(attempt===3||error.retryable===false)throw error;await wait(attempt*5000,signal);}
 }
}
export async function runImportJob(pool: Pool,initial: ImportJob,{now=Date.now,wait=abortableSleep,read=readImportRequest}={}){
 let job=initial;
 while(job.status==='running'){
  const controller=new AbortController();let checking=false;
  const check=async()=>{if(checking)return;checking=true;try{const row=(await searchRepository.readStatus(pool,[job.id])).rows[0];if(row?.status!=='running')controller.abort();}catch(error){controller.abort(error);}finally{checking=false;}};
  await check();if(controller.signal.aborted)return;
  const monitor=setInterval(()=>void check(),1000);
  try{
   let cursor: ImportCursor & {page: number; position: number}={page:1,position:0,...job.cursor};
   if(!cursor.items){
    if(job.source.kind==='manual')cursor={...cursor,items:job.source.urls.map(url=>({url})),finished:true};
    else if(job.source.kind==='video')cursor={...cursor,items:[{url:parseImportSource('video',job.source.input).url}],finished:true};
    else{
     const result=(await read<SourcePage>('/api/bilibili-source?'+new URLSearchParams({kind:job.source.kind,input:job.source.input,page:cursor.page as unknown as string,...(cursor.sourceCursor?{after:cursor.sourceCursor}:{})}),controller.signal,{wait}))!;
     if(!Array.isArray(result.items)||typeof result.finished!=='boolean')throw Error('来源分页结果不完整');
     cursor={...cursor,items:result.items,finished:result.finished,position:0,nextSourceCursor:result.nextSourceCursor};
     job.total=result.total??(result.finished?Number(job.completed)+result.items.length:null);
    }
    await repository.setPage(pool,[job.id,JSON.stringify(cursor),job.total]);
   }
   if(cursor.position>=cursor.items!.length){
    if(cursor.finished){await repository.completeImport(pool,[job.id]);return;}
    cursor={page:cursor.page+1,position:0,...(cursor.nextSourceCursor?{sourceCursor:cursor.nextSourceCursor}:{})};
    await repository.setCursor(pool,[job.id,JSON.stringify(cursor)]);
   }else{
    const item=cursor.items![cursor.position];
    const started=await searchRepository.setRunningTitle(pool,[job.id,item.title||item.bvid||job.source.input]);if(!started.rows.length)return;
    const sourceKey=job.source.kind!=='video'&&/^BV[0-9A-Za-z]{10}$/.test(item.bvid||'')?importSourceKey(job.source as SourceInput):null;
    const fingerprint=sourceKey?importItemFingerprint(item):null;
    const seen=sourceKey?(await repository.readFingerprint(pool,[sourceKey,item.bvid])).rows[0]:null;
    const skipped=!!sourceKey&&seen?.fingerprint===fingerprint;
    const result=item.unavailable||skipped?null:await read<CollectionResult>('/api/bilibili-collection?'+new URLSearchParams({url:item.url||`https://www.bilibili.com/video/${item.bvid}/`,bulk:'1',...(job.source.kind==='manual'?{manual:'1'}:{})}),controller.signal,{wait});
    if(result&&!result.item?.parts?.length)throw Error('视频分P列表不完整');
    cursor.position++;
    await transaction(pool,async client=>{
     const locked=(await searchRepository.lockStatus(client,[job.id])).rows[0];if(locked?.status!=='running')return;
     let counts={added:0,pending:0,filtered:0};
     if(result){const row=(await libraryRepository.lockTaskLibrary(client)).rows[0];counts=job.source.kind==='manual'?await importManualItem(client,row,result.item!,job,item.url!):await importItem(client,row,result.item!,job.id,job.actor);}
     if(sourceKey&&!skipped)await repository.saveFingerprint(client,[sourceKey,item.bvid,fingerprint]);
     if(skipped)await repository.markSkipped(client,[job.id]);
     await repository.completeItem(client,[job.id,JSON.stringify(cursor),counts.added,counts.pending,counts.filtered]);
    });
   }
  }catch(cause){
   const error=cause as JobFailure;
   if(controller.signal.aborted)return;
   if(error.code==='SOURCE_NOT_FOUND'){
    await repository.failMissingSource(pool,[job.id,JSON.stringify([{message:error.message,code:error.code,upstreamCode:error.upstreamCode,retryable:false,attempts:error.attempts||1}])]);return;
   }
   const resume=error.retryable===false?null:new Date(now()+600000).toISOString();
   await repository.pauseImport(pool,[job.id,resume,JSON.stringify([{message:error.message,attempts:error.attempts||1,code:error.code,upstreamCode:error.upstreamCode,httpStatus:error.httpStatus,stage:error.stage,retryable:error.retryable}])]);return;
  }finally{clearInterval(monitor);}
  job=(await searchRepository.readJob(pool,[job.id])).rows[0] as ImportJob;
 }
}
