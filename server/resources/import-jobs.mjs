import {acceptTaskSubmission} from '../tasks/task-submission.mjs';
import {saveHistorySnapshot} from '../library/history.mjs';
import {randomUUID} from 'node:crypto';
import worker from '../../worker/index.js';
import {parseImportSource,detectImportSource} from '../../worker/source-import.mjs';
import {abortableSleep} from '../../worker/search-policy.mjs';
import {transaction} from '../db/database.mjs';
import {validateLibrary,enforceRecordingStatus} from '../library/library.mjs';
import {enforceUploaderTags} from '../library/uploader-tags.mjs';
import {planSourceImport,tagNewResources,videoSourceTags,sourceImportCandidates,sourceCandidateQuery} from '../../shared/rules/new-resource-rules.mjs';
import {resourceIdentity} from '../../shared/rules/search-rules.mjs';
import {recordActivity} from '../accounts/audit.mjs';
import {importSourceKey,importItemFingerprint,incrementalImportSchema} from './import-incremental.mjs';
import {inferVideoTags} from '../../shared/rules/tag-rules.mjs';

export const importJobSchema=incrementalImportSchema+`
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS job_type text NOT NULL DEFAULT 'search';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS source jsonb;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS cursor jsonb NOT NULL DEFAULT '{}';
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS total integer;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS pending integer NOT NULL DEFAULT 0;
ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS filtered integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS resource_import_reviews (
 id text PRIMARY KEY, job_id text, status text NOT NULL DEFAULT 'pending',
 payload jsonb NOT NULL, track_id text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS pending_resource_import_reviews ON resource_import_reviews(created_at,id) WHERE status='pending';`;

export async function createImportJob(pool,source,actor){
 if(!source||typeof source.input!=='string'||source.input.length>2000)throw Object.assign(Error('请输入来源链接或 ID'),{status:400});
 try{if(!source.kind||source.kind==='auto')source=detectImportSource(source.input);parseImportSource(source.kind,source.input);}catch(error){error.status=400;throw error;}
 const input={kind:source.kind,input:source.input.trim()};
 return transaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742901)');
  const existing=(await client.query("SELECT * FROM resource_search_jobs WHERE job_type='import' AND source=$1::jsonb AND status IN ('queued','running','paused') ORDER BY created_at,id LIMIT 1",[JSON.stringify(input)])).rows[0];
  if(existing)return existing;
  const row=(await client.query("INSERT INTO resource_search_jobs(id,status,track_ids,job_type,source,cursor,total,resource_track_ids,created_at) VALUES($1,'queued','[]','import',$2,$3,$4,'[]',clock_timestamp()) RETURNING *",[randomUUID(),JSON.stringify(input),JSON.stringify({page:1,position:0}),input.kind==='video'?1:null])).rows[0];
  if(actor){await client.query('UPDATE resource_search_jobs SET actor=$2 WHERE id=$1',[row.id,JSON.stringify(actor)]);await recordActivity(client,actor,'import.submit',{jobId:row.id,source:input});}
  return row;
 });
}

export async function createManualImportJob(pool,input,actor,requestId){
 if(!input||typeof input.trackId!=='string'||(input.versionId!=null&&typeof input.versionId!=='string')||!Array.isArray(input.urls)||!input.urls.length||input.urls.length>50)throw Object.assign(Error('请选择一首歌曲并输入 1 至 50 个视频链接'),{status:400});
 const urls=[...new Set(input.urls.map(value=>{
  if(typeof value!=='string'||value.length>2000)throw Object.assign(Error('视频链接无效'),{status:400});
  try{const canonical=parseImportSource('video',value).url,part=new URL(value).searchParams.get('p');if(part!==null&&!/^[1-9]\d{0,4}$/.test(part))throw Error('分 P 编号无效');return canonical+(part?'?p='+part:'');}catch(error){throw Object.assign(error,{status:400});}
 }))];
 return acceptTaskSubmission(pool,{requestId,actor,kind:'manual',intent:{trackId:input.trackId,versionId:input.versionId||null,urls}},async client=>{
  await client.query('SELECT pg_advisory_xact_lock(742901)');
  const data=(await client.query("SELECT data FROM library_state WHERE id='main'")).rows[0]?.data;
  const track=data?.tracks.find(t=>t.id===input.trackId);if(!track)throw Object.assign(Error('目标歌曲已删除，请刷新后重试'),{status:409});
  const versions=data.versions.filter(v=>v.trackId===track.id),versionId=input.versionId|| (versions.length===1?versions[0].id:null);
  if((versionId&&!versions.some(v=>v.id===versionId))||(!versionId&&versions.length>1))throw Object.assign(Error('请选择这首歌曲的原唱'),{status:400});
  const source={kind:'manual',input:track.title,trackId:track.id,versionId,urls};
  const existing=(await client.query("SELECT * FROM resource_search_jobs WHERE job_type='import' AND source=$1::jsonb AND status IN ('queued','running','paused') ORDER BY created_at,id LIMIT 1",[JSON.stringify(source)])).rows[0];if(existing)return existing;
  const row=(await client.query("INSERT INTO resource_search_jobs(id,status,track_ids,job_type,source,cursor,total,resource_track_ids,created_at) VALUES($1,'queued','[]','import',$2,$3,$4,'[]',clock_timestamp()) RETURNING *",[randomUUID(),JSON.stringify(source),JSON.stringify({page:1,position:0}),urls.length])).rows[0];
  if(actor){await client.query('UPDATE resource_search_jobs SET actor=$2 WHERE id=$1',[row.id,JSON.stringify(actor)]);await recordActivity(client,actor,'import.manual-submit',{jobId:row.id,source});}return row;
 },async(client,id)=>{return (await client.query('SELECT * FROM resource_search_jobs WHERE id=$1',[id])).rows[0];});
}
function duration(value){
 if(typeof value==='string'&&value.includes(':'))return value;
 const n=Math.max(0,Math.floor(Number(value)||0)),hours=Math.floor(n/3600),minutes=Math.floor(n%3600/60),seconds=String(n%60).padStart(2,'0');
 return hours?`${hours}:${String(minutes).padStart(2,'0')}:${seconds}`:`${minutes}:${seconds}`;
}
export function unclassifiedTrack(data){
 let track=data.tracks.find(t=>t.id==='unclassified-resources')||data.tracks.find(t=>t.title==='未归类');
 if(!track){track={id:'unclassified-resources',title:'未归类',aliases:[],tagIds:[],note:''};data.tracks.push(track);}
 return track;
}
export function appendImportPart(data,item,part,trackId,versionId,{manual=false}={}){
 const track=data.tracks.find(t=>t.id===trackId);if(!track)throw Object.assign(Error('目标歌曲已删除，请重新核对'),{status:409});
 const songVersions=data.versions.filter(v=>v.trackId===trackId),ids=new Set(songVersions.map(v=>v.id));
 const url=`https://www.bilibili.com/video/${item.bvid}/?p=${Number(part.page)||1}`;
 if(data.videos.some(v=>ids.has(v.songVersionId)&&resourceIdentity(v.url)===resourceIdentity(url)))return 0;
 let version=versionId?songVersions.find(v=>v.id===versionId):songVersions.length===1?songVersions[0]:songVersions.find(v=>v.displayName==='待确认演唱者');
 if(versionId&&!version)throw Object.assign(Error('原唱已变化，请重新核对'),{status:409});
 if(!version){version={id:'version-background-'+randomUUID(),trackId,displayName:'待确认演唱者',tagIds:[],note:''};data.versions.push(version);}
 const video={id:'video-background-'+randomUUID(),songVersionId:version.id,title:item.title+(item.parts?.length>1?` / ${part.part||'P'+part.page}`:''),sourceTitle:item.title,sourcePartTitle:part.part||'',sourceTags:videoSourceTags(item),url,platform:'Bilibili',duration:duration(part.duration),uploader:item.author||'',uploaderId:/^[1-9]\d*$/.test(String(item.uploaderId||''))?String(item.uploaderId):null,priority:Number(item.videoWeight)||0,weightMetadata:item.weightMetadata,available:true,reviewEligible:true,tagIds:[],note:''};
 if(manual){video.tagIds=inferVideoTags(item.title,part.part||'',url,[track.title,...track.aliases||[]]);if(!video.tagIds.length)video.tagIds.push('vocal-unmarked');}
 else{tagNewResources([video],data.videos,[track.title,...track.aliases||[]]);video.tagIds.push('pending-review');}
 for(const id of video.tagIds)if(!data.tags.some(t=>t.id===id))data.tags.push({id,name:({on:'On Vocal',off:'Off Vocal','pending-review':'待审核','vocal-unmarked':'未标注Vocal','custom-time-anomaly':'时间异常'})[id]||id,scope:'video'});
 data.videos.push(video);return 1;
}
export async function saveImportedLibrary(client,row,data,actor,jobId,{background=true}={}){
 enforceUploaderTags(data);enforceRecordingStatus(data);validateLibrary(data);
 await saveHistorySnapshot(client,row.version,row.data,{background});
 const version=randomUUID();await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main'",[data,version]);
 const oldTrackIds=new Set(row.data.tracks.map(t=>t.id)),oldResourceIds=new Set(row.data.videos.map(v=>v.id));
 await recordActivity(client,actor,'import.write',{jobId,version,previousVersion:row.version,trackIds:data.tracks.filter(t=>!oldTrackIds.has(t.id)).map(t=>t.id),resourceIds:data.videos.filter(v=>!oldResourceIds.has(v.id)).map(v=>v.id)});
}
export async function importItem(client,row,item,jobId,actor){
 if(item.metadataComplete===false||!item.parts?.length)throw Error('视频分P目录不完整，请重试');
 const data=structuredClone(row.data),plan=planSourceImport(data.tracks,item,data.versions);let added=0,pending=0;
 for(const entry of plan){
  const id=resourceIdentity(`https://www.bilibili.com/video/${item.bvid}/?p=${entry.part.page||1}`);
  // Pending and ignored choices remain durable. A resolved review only
  // suppresses reimport while its resource still exists in the library.
  const review=(await client.query('SELECT status FROM resource_import_reviews WHERE id=$1',[id])).rows[0];
  if(review&&(review.status!=='resolved'||data.videos.some(video=>resourceIdentity(video.url)===id)))continue;
  if(entry.trackId){added+=appendImportPart(data,item,entry.part,entry.trackId,entry.versionId);continue;}
  if(data.videos.some(video=>resourceIdentity(video.url)===id))continue;
  const candidateIds=[...new Set([...(entry.candidateIds||[]),...sourceImportCandidates(data.tracks,sourceCandidateQuery(item,entry.part),{automatic:true,versions:data.versions}).map(c=>c.track.id)])];
  const needsReview=/(?:分词版|mv\s*&\s*live|live现场|cp联动)/iu.test(item.title);
  if(!candidateIds.length&&!needsReview&&entry.status!=='review'){added+=appendImportPart(data,item,entry.part,unclassifiedTrack(data).id);continue;}
  pending+=await saveResourceReview(client,jobId,item,{...entry,candidateIds,reason:entry.status==='review'?entry.reason:'fuzzy'},{reopenResolved:review?.status==='resolved'});
 }
 if(added)await saveImportedLibrary(client,row,data,actor,jobId);
 return {added,pending,filtered:(item.parts||[]).length-plan.length};
}
export async function importManualItem(client,row,item,job,sourceUrl){
 if(item.metadataComplete===false||!item.parts?.length)throw Error('视频分P目录不完整，请重试');
 const data=structuredClone(row.data),source=job.source;
 const track=data.tracks.find(t=>t.id===source.trackId);if(!track)throw Object.assign(Error('目标歌曲已删除，请重新选择歌曲'),{retryable:false});
 const versions=data.versions.filter(v=>v.trackId===track.id);
 if((source.versionId&&!versions.some(v=>v.id===source.versionId))||(!source.versionId&&versions.length>1))throw Object.assign(Error('目标原唱已变化，请重新选择'),{retryable:false});
 const selected=new URL(sourceUrl).searchParams.get('p'),parts=selected?item.parts.filter(p=>Number(p.page)===Number(selected)):item.parts;
 if(!parts.length)throw Object.assign(Error('指定的视频分P不存在，请检查链接'),{retryable:false});
 let added=0;for(const part of parts)added+=appendImportPart(data,item,part,track.id,source.versionId,{manual:true});
 if(added)await saveImportedLibrary(client,row,data,job.actor,job.id);
 return {added,pending:0,filtered:0};
}
export async function saveResourceReview(client,jobId,item,entry,{reopenResolved=false}={}){
 const id=resourceIdentity(`https://www.bilibili.com/video/${item.bvid}/?p=${entry.part.page||1}`);
 const payload={item:{...item,parts:[entry.part]},partCount:item.parts.length,part:entry.part,candidateIds:entry.candidateIds||[],reason:entry.reason};
 const saved=await client.query("INSERT INTO resource_import_reviews(id,job_id,payload) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload,status='pending',track_id=NULL,updated_at=now() WHERE $4::boolean AND resource_import_reviews.status='resolved' RETURNING id",[id,jobId,JSON.stringify(payload),reopenResolved]);
 return saved.rows.length;
}
export async function listImportReviews(pool,page=1){
 const index=Number(page);if(!Number.isInteger(index)||index<1||index>100000)throw Object.assign(Error('页码无效'),{status:400});
 const total=Number((await pool.query("SELECT count(*) AS count FROM resource_import_reviews WHERE status='pending'")).rows[0].count);
 const items=(await pool.query("SELECT id,payload,created_at FROM resource_import_reviews WHERE status='pending' ORDER BY created_at,id LIMIT 30 OFFSET $1",[(index-1)*30])).rows;
 return {items,total,page:index};
}
export async function resolveImportReview(pool,input,actor){
 if(!input||typeof input.id!=='string'||!['match','unclassified','ignore'].includes(input.action))throw Object.assign(Error('核对操作无效'),{status:400});
 return transaction(pool,async client=>{
  const review=(await client.query('SELECT * FROM resource_import_reviews WHERE id=$1 FOR UPDATE',[input.id])).rows[0];
  if(!review)throw Object.assign(Error('待核对资源不存在'),{status:404});
  if(review.status!=='pending')return {status:review.status,added:0};
  let added=0,trackId=input.trackId;
  if(input.action!=='ignore'){
   const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
   const data=structuredClone(row.data);
   if(input.action==='unclassified')trackId=unclassifiedTrack(data).id;
   const selections=input.action==='unclassified'?[{trackId}]:input.targets||[{trackId,versionId:input.versionId}];
   if(!Array.isArray(selections)||!selections.length||selections.length>100||selections.some(s=>!s||typeof s.trackId!=='string'||(s.versionId!=null&&typeof s.versionId!=='string')))throw Object.assign(Error('请选择有效的歌曲和原唱'),{status:400});
   const seen=new Set();for(const selection of selections){if(seen.has(selection.trackId))continue;seen.add(selection.trackId);added+=appendImportPart(data,review.payload.item,review.payload.part,selection.trackId,selection.versionId);}
   trackId=selections[0].trackId;
   if(added||input.action==='match')await saveImportedLibrary(client,row,data,actor,review.job_id,{background:false});
  }
  const status=input.action==='ignore'?'ignored':'resolved';
  await client.query('UPDATE resource_import_reviews SET status=$2,track_id=$3,updated_at=now() WHERE id=$1',[input.id,status,trackId||null]);
  await recordActivity(client,actor,'import.review',{reviewId:input.id,action:input.action,status,trackId,targets:input.targets,added});
  return {status,added,trackId};
 });
}

export async function readImportRequest(path,signal,{wait=abortableSleep,fetcher=worker.fetch.bind(worker)}={}){
 for(let attempt=1;attempt<=3;attempt++){
  signal.throwIfAborted();
  try{
   const response=await fetcher(new Request('http://127.0.0.1'+path,{signal}),{},{waitUntil(p){p.catch(()=>{});}});
   signal.throwIfAborted();const body=await response.json();
   if(!response.ok)throw Object.assign(Error(body.message||'读取失败'),{retryable:body.retryable??(response.status>=500||response.status===429),code:body.code,upstreamCode:body.upstreamCode,httpStatus:body.httpStatus,stage:body.stage});
   return body;
  }catch(error){signal.throwIfAborted();error.attempts=attempt;if(attempt===3||error.retryable===false)throw error;await wait(attempt*5000,signal);}
 }
}
export async function runImportJob(pool,initial,{now=Date.now,wait=abortableSleep,read=readImportRequest}={}){
 let job=initial;
 while(job.status==='running'){
  const controller=new AbortController();let checking=false;
  const check=async()=>{if(checking)return;checking=true;try{const row=(await pool.query('SELECT status FROM resource_search_jobs WHERE id=$1',[job.id])).rows[0];if(row?.status!=='running')controller.abort();}catch(error){controller.abort(error);}finally{checking=false;}};
  await check();if(controller.signal.aborted)return;
  const monitor=setInterval(()=>void check(),1000);
  try{
   let cursor={page:1,position:0,...job.cursor};
   if(!cursor.items){
    if(job.source.kind==='manual')cursor={...cursor,items:job.source.urls.map(url=>({url})),finished:true};
    else if(job.source.kind==='video')cursor={...cursor,items:[{url:parseImportSource('video',job.source.input).url}],finished:true};
    else{
     const result=await read('/api/bilibili-source?'+new URLSearchParams({kind:job.source.kind,input:job.source.input,page:cursor.page,...(cursor.sourceCursor?{after:cursor.sourceCursor}:{})}),controller.signal,{wait});
     if(!Array.isArray(result.items)||typeof result.finished!=='boolean')throw Error('来源分页结果不完整');
     cursor={...cursor,items:result.items,finished:result.finished,position:0,nextSourceCursor:result.nextSourceCursor};
     job.total=result.total??(result.finished?Number(job.completed)+result.items.length:null);
    }
    await pool.query("UPDATE resource_search_jobs SET cursor=$2,total=$3,updated_at=now() WHERE id=$1 AND status='running'",[job.id,JSON.stringify(cursor),job.total]);
   }
   if(cursor.position>=cursor.items.length){
    if(cursor.finished){await pool.query("UPDATE resource_search_jobs SET status='completed',current_title=NULL,failures='[]',updated_at=now() WHERE id=$1 AND status='running'",[job.id]);return;}
    cursor={page:cursor.page+1,position:0,...(cursor.nextSourceCursor?{sourceCursor:cursor.nextSourceCursor}:{})};
    await pool.query("UPDATE resource_search_jobs SET cursor=$2,updated_at=now() WHERE id=$1 AND status='running'",[job.id,JSON.stringify(cursor)]);
   }else{
    const item=cursor.items[cursor.position];
    const started=await pool.query("UPDATE resource_search_jobs SET current_title=$2,updated_at=now() WHERE id=$1 AND status='running' RETURNING id",[job.id,item.title||item.bvid||job.source.input]);if(!started.rows.length)return;
    const sourceKey=job.source.kind!=='video'&&/^BV[0-9A-Za-z]{10}$/.test(item.bvid||'')?importSourceKey(job.source):null;
    const fingerprint=sourceKey?importItemFingerprint(item):null;
    const seen=sourceKey?(await pool.query('SELECT fingerprint FROM resource_import_seen WHERE source_key=$1 AND bvid=$2',[sourceKey,item.bvid])).rows[0]:null;
    const skipped=!!sourceKey&&seen?.fingerprint===fingerprint;
    const result=item.unavailable||skipped?null:await read('/api/bilibili-collection?'+new URLSearchParams({url:item.url||`https://www.bilibili.com/video/${item.bvid}/`,bulk:'1',...(job.source.kind==='manual'?{manual:'1'}:{})}),controller.signal,{wait});
    if(result&&!result.item?.parts?.length)throw Error('视频分P列表不完整');
    cursor.position++;
    await transaction(pool,async client=>{
     const locked=(await client.query('SELECT status FROM resource_search_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];if(locked?.status!=='running')return;
     let counts={added:0,pending:0,filtered:0};
     if(result){const row=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];counts=job.source.kind==='manual'?await importManualItem(client,row,result.item,job,item.url):await importItem(client,row,result.item,job.id,job.actor);}
     if(sourceKey&&!skipped)await client.query('INSERT INTO resource_import_seen(source_key,bvid,fingerprint) VALUES($1,$2,$3) ON CONFLICT(source_key,bvid) DO UPDATE SET fingerprint=excluded.fingerprint,processed_at=now()',[sourceKey,item.bvid,fingerprint]);
     if(skipped)await client.query('UPDATE resource_search_jobs SET skipped=skipped+1 WHERE id=$1',[job.id]);
     await client.query("UPDATE resource_search_jobs SET cursor=$2,completed=completed+1,added=added+$3,pending=pending+$4,filtered=filtered+$5,failures='[]',updated_at=now() WHERE id=$1",[job.id,JSON.stringify(cursor),counts.added,counts.pending,counts.filtered]);
    });
   }
  }catch(error){
   if(controller.signal.aborted)return;
   if(error.code==='SOURCE_NOT_FOUND'){
    await pool.query("UPDATE resource_search_jobs SET status='failed',retry_not_before=NULL,current_title=NULL,failures=$2,updated_at=now() WHERE id=$1 AND status='running'",[job.id,JSON.stringify([{message:error.message,code:error.code,upstreamCode:error.upstreamCode,retryable:false,attempts:error.attempts||1}])]);return;
   }
   const resume=error.retryable===false?null:new Date(now()+600000).toISOString();
   await pool.query("UPDATE resource_search_jobs SET status='paused',retry_not_before=$2,failures=$3,updated_at=now() WHERE id=$1 AND status='running'",[job.id,resume,JSON.stringify([{message:error.message,attempts:error.attempts||1,code:error.code,upstreamCode:error.upstreamCode,httpStatus:error.httpStatus,stage:error.stage,retryable:error.retryable}])]);return;
  }finally{clearInterval(monitor);}
  job=(await pool.query('SELECT * FROM resource_search_jobs WHERE id=$1',[job.id])).rows[0];
 }
}
