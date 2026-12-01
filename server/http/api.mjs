import {createResourceCheck,listResourceChecks,cancelResourceCheck,setResourceCheckPaused} from '../resources/resource-check.mjs';
import {listSchedules,saveSchedule,controlSchedule} from '../schedules/schedules.mjs';
import {deleteFinishedTasks} from '../tasks/task-history.mjs';
import {registerUser,loginUser,userSession,changePassword} from '../accounts/users.mjs';
import {tokenHash} from '../accounts/auth.mjs';
import {setFavoritesBatch} from '../accounts/favorites.mjs';
import {listFavoriteCollections,changeFavoriteCollections} from '../accounts/favorite-collections.mjs';
import {listResourcePreferences,setResourcePreference} from '../accounts/resource-preferences.mjs';
import {readLibrary, readLibraryUpdate, readLibraryVersion, saveLibrary, saveLibraryChanges} from '../library/library.mjs';
import {loginAdmin, isAdmin} from '../accounts/auth.mjs';
import {createResourceJob,latestResourceJob,cancelResourceJob,setResourceJobPaused} from '../resources/resource-jobs.mjs';
import {createImportJob,createManualImportJob,listImportReviews,resolveImportReview} from '../resources/import-jobs.mjs';
import {createKtvClient} from '../ktv/ktv.mjs';
import {createKtvBatch,readKtvBatch,resumeKtvBatch} from '../ktv/ktv-batches.mjs';
import {createVocalJob,listVocalJobs,cancelVocalJob,setVocalJobPaused} from '../vocal/vocal-jobs.mjs';

export const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}});
const badRequest = message => Object.assign(new Error(message), {status:400});
function username(value) {
  if (typeof value !== 'string') throw badRequest('用户名格式不正确');
  const name = value.trim();
  if ([...name].length < 2 || [...name].length > 24 || /[\u0000-\u001f\u007f]/.test(name)) throw badRequest('用户名长度应为 2 到 24 个字符');
  return name;
}
async function body(request) {
  try {return await request.json();} catch {throw badRequest('请求必须是 JSON');}
}
export function createApi(pool, {readOnly = false, allowedOrigins = [], ktv = createKtvClient()} = {}) {
  const limits = new Map();
  function rateLimit(request, bucket, max) {
    const ip = request.headers.get('X-Real-IP') || 'local';
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    let row = limits.get(key);
    if (!row || row.until < now) { row={count:0,until:now+60000}; limits.set(key,row); }
    if (limits.size > 10000) for (const [k,v] of limits) if(v.until<now) limits.delete(k);
    if (++row.count > max) throw Object.assign(new Error('操作过于频繁，请稍后重试'),{status:429});
  }
  const handle = async request => {
    const url = new URL(request.url), route = url.pathname;
    const cookieToken = request.headers.get('Cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith('__Host-atlas_session='))?.slice('__Host-atlas_session='.length) || '';
    const token = request.headers.get('Authorization')?.replace(/^Bearer /,'') || cookieToken;
    const account=async()=>{
      try{return {...await userSession(pool,token),kind:'user'};}
      catch(error){
        if(error.status!==401)throw error;
        if(await isAdmin(pool,token)){
          const row=(await pool.query('SELECT a.id,a.email FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.enabled',[tokenHash(token)])).rows[0];
          if(row)return {id:row.id,username:row.email,kind:'admin'};
        }
        throw error;
      }
    };
    const sessionCookie = value => '__Host-atlas_session=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (value ? 2592000 : 0);
    const sessionResponse = (session, status = 200) => json(session,status,{'Set-Cookie':sessionCookie(session.access_token)});
    if (!['/api/schedules','/api/resource-checks','/api/vocal-jobs','/api/ktv/room','/api/ktv/song','/api/ktv/batches','/api/import-reviews','/api/resource-jobs','/api/health','/api/library','/api/users/login','/api/users/register','/api/users/password','/api/users/session','/api/users/logout','/api/favorites','/api/favorites/batch','/api/favorite-collections','/api/resource-preferences','/api/admin/login','/api/admin/session'].includes(route)) return null;
    try {
      if (request.method === 'OPTIONS') return json({message:'不支持跨站请求'},403);
      if (!['GET','HEAD'].includes(request.method)) {
        const origin=request.headers.get('Origin');
        if(origin && origin !== url.origin && !allowedOrigins.includes(origin)) throw Object.assign(new Error('不允许跨站修改'),{status:403});
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw badRequest('请求必须使用 application/json');
        rateLimit(request,route,route.startsWith('/api/users/') || route === '/api/admin/login' ? 10 : 120);
        if(route === '/api/users/login'){const clone=await body(request.clone());rateLimit(request,'account:'+String(clone.username||'').trim().toLowerCase(),5);}
        if (readOnly) throw Object.assign(new Error('正在迁移数据，请稍后再保存'),{status:503});
      }
      if (route === '/api/health' && request.method === 'GET') {
        await pool.query('SELECT 1');
        return json({service:'nicokara-atlas',success:true,storage:'ecs-postgresql',readOnly});
      }
      if(route==='/api/schedules'){
        const actor=await account();
        if(request.method==='GET')return json(await listSchedules(pool));
        if(request.method==='POST'){
          const input=await body(request);
          return json(input.action&&input.action!=='save'?await controlSchedule(pool,input,actor):await saveSchedule(pool,input,actor));
        }
      }
      if (route === '/api/ktv/room' && request.method === 'GET') {
        rateLimit(request,route,60);
        const room = await ktv.readRoom(url.searchParams.get('roomId'),url.searchParams.get('uuid'));
        return json({roomId:room.roomId,uuid:room.uuid,queuedCount:room.queuedCount});
      }
      if (route === '/api/ktv/song' && request.method === 'POST') return json(await ktv.add(await body(request)));
      if(route==='/api/ktv/batches'){
        if(request.method==='POST'){const input=await body(request);return json(input.action==='resume'?await resumeKtvBatch(pool,input):await createKtvBatch(pool,input,ktv),202);}
        if(request.method==='GET'){rateLimit(request,route,120);return json(await readKtvBatch(pool,url.searchParams.get('id')));}
      }
      if (route === '/api/library') {
        if (request.method === 'GET') {if(url.searchParams.has('version'))await account();return json(url.searchParams.has('version') ? await readLibraryVersion(pool, url.searchParams.get('version')) : url.searchParams.has('since') ? await readLibraryUpdate(pool,url.searchParams.get('since')) : await readLibrary(pool));}
        if (request.method === 'PUT' || request.method === 'PATCH') {
          const actor=await account();
          const input = await body(request);
          if (request.method === 'PATCH') return json(await saveLibraryChanges(pool, input.changes, {compact: input.compact === true, baseVersion: input.baseVersion,actor}));
          return json(await saveLibrary(pool,input.data,input.expectedVersion,actor));
        }
      }
      if(route==='/api/resource-jobs') {
        if(request.method==='GET')return json(await latestResourceJob(pool));
        if(request.method==='POST'){
          const actor=await account();
          const input=await body(request);
          if(input.action==='dismiss')return json(await deleteFinishedTasks(pool,'resource',input.ids||[input.id]));
          if(input.action==='cancel')return json(await cancelResourceJob(pool,input.id));
          if(input.action==='pause'||input.action==='resume')return json(await setResourceJobPaused(pool,input.id,input.action==='pause'));
          if(input.manualImport)return json(await createManualImportJob(pool,input.manualImport,actor,input.requestId),202);
          if(input.source)return json(await createImportJob(pool,input.source,actor),202);
          return json(await createResourceJob(pool,input.trackIds,actor,input.requestId),202);
        }
      }
      if(route==='/api/import-reviews'){
        if(request.method==='GET'){await account();return json(await listImportReviews(pool,url.searchParams.get('page')||1));}
        if(request.method==='POST'){
          const actor=await account();
          return json(await resolveImportReview(pool,await body(request),actor));
        }
      }
      if(route === '/api/users/register' && request.method==='POST') {const input=await body(request);return sessionResponse(await registerUser(pool,username(input.username),input.password),201);}
      if(route==='/api/resource-checks'){
        const actor=await account();
        if(request.method==='GET')return json(await listResourceChecks(pool));
        if(request.method==='POST'){
          const input=await body(request);
          if(input.action==='dismiss')return json(await deleteFinishedTasks(pool,'check',input.ids||[input.id]));
          if(input.action==='pause'||input.action==='resume')return json(await setResourceCheckPaused(pool,input.id,input.action==='pause'));
          if(input.action==='cancel')return json(await cancelResourceCheck(pool,input.id));
          return json(await createResourceCheck(pool,input.videoIds,actor,input.requestId),201);
        }
      }

      if(route==='/api/vocal-jobs'){
        const actor=await account();
        if(request.method==='GET')return json(await listVocalJobs(pool));
        if(request.method==='POST'){
          const input=await body(request);
          if(input.action==='dismiss')return json(await deleteFinishedTasks(pool,'vocal',input.ids||[input.id]));
          if(input.action==='pause'||input.action==='resume')return json(await setVocalJobPaused(pool,input.id,input.action==='pause'));
          if(input.action==='cancel')return json(await cancelVocalJob(pool,input.id));
          return json(await createVocalJob(pool,input.videoIds,actor,{relabel:input.relabel===true,requestId:input.requestId}),202);
        }
      }
      if(route === '/api/users/login' && request.method==='POST') {const input=await body(request);return sessionResponse(await loginUser(pool,username(input.username),input.password));}
      if(route === '/api/users/session' && request.method==='GET') {const user=await userSession(pool,token,false);return json({username:user.username,must_change_password:user.must_change_password});}
      if(route === '/api/users/password' && request.method==='POST') {const input=await body(request);return sessionResponse(await changePassword(pool,token,input.oldPassword,input.newPassword));}
      if(route === '/api/users/logout' && request.method==='POST') {await pool.query('DELETE FROM user_sessions WHERE token_hash=$1',[tokenHash(token)]);return json({success:true},200,{'Set-Cookie':sessionCookie('')});}
      if(route === '/api/resource-preferences') {
        const user=await account();
        if(request.method==='GET')return json(await listResourcePreferences(pool,user.id));
        if(request.method==='POST')return json(await setResourcePreference(pool,user.id,await body(request)));
      }
      if(route === '/api/favorites/batch' && request.method==='POST') {
        const user=await userSession(pool,token),input=await body(request);
        return json(await setFavoritesBatch(pool,user.id,input.itemIds,input.enabled));
      }
      if(route === '/api/favorite-collections') {
        const user=await userSession(pool,token);
        if(request.method==='GET')return json(await listFavoriteCollections(pool,user.id));
        if(request.method==='POST')return json(await changeFavoriteCollections(pool,user.id,await body(request)));
      }
      if(route === '/api/favorites') {
        const user=await userSession(pool,token);
        if(request.method==='GET') {const result=await pool.query('SELECT item_id FROM user_favorites WHERE profile_id=$1 ORDER BY created_at',[user.id]);return json(result.rows.map(row=>row.item_id));}
        if(request.method==='POST') {
          const input=await body(request);
          if(typeof input.itemId!=='string'||!input.itemId||input.itemId.length>256||typeof input.enabled!=='boolean')throw badRequest('收藏参数格式不正确');
          await setFavoritesBatch(pool,user.id,[input.itemId],input.enabled);
          return json({success:true});
        }
      }
      if(route === '/api/admin/login' && request.method === 'POST') {
        const input=await body(request);
        return json(await loginAdmin(pool,input.email,input.password));
      }
      if(route === '/api/admin/session' && request.method === 'GET') return json({admin:await isAdmin(pool,token)});
      return json({message:'Method not allowed'},405,{'Allow':route==='/api/library'?'GET, PUT, PATCH':'GET, POST'});
    } catch(error) {
      if(!error.status) console.error('API error:',error.code || error.name);
      return json({message:error.status?error.message:'服务器暂时无法处理请求',code:error.status?error.code:undefined,conflicts:error.status === 409 ? error.conflicts : undefined},error.status||500);
    }
  };
  return async request => {
    const origin=request.headers.get('Origin');
    const permitted=origin && allowedOrigins.includes(origin);
    if(request.method === 'OPTIONS' && permitted) return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, PUT, PATCH, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization, Content-Encoding','Access-Control-Allow-Credentials':'true','Vary':'Origin'}});
    const response=await handle(request);
    if(!response||!permitted)return response;
    response.headers.set('Access-Control-Allow-Origin',origin);
    response.headers.set('Access-Control-Allow-Credentials','true');
    response.headers.set('Vary','Origin');
    return response;
  };
}
