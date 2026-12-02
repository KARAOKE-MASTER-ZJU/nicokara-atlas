import type {Pool} from 'pg';
import {createLegacyRoutes, legacyPaths} from '../../http/legacy-routes.mjs';
import type {KtvClient} from '../domains/ktv/client.js';
import {resolveActor} from '../domains/accounts/service.js';
import type {RouteContext, Routes} from './context.js';
import {assertWriteOrigin, withCors} from './cors.js';
import {createRateLimit} from './rate-limit.js';
import {apiError, badRequest, json, readJson} from './response.js';
import {accountRoutes} from './routes/accounts.js';
import {favoriteRoutes} from './routes/favorites.js';
import {healthRoutes} from './routes/health.js';
import {createKtvRoutes} from './routes/ktv.js';
import {libraryRoutes} from './routes/library.js';
import {resourceRoutes} from './routes/resources.js';
import {readToken} from './session.js';

export function createApi(pool: Pool, {
  readOnly=false, allowedOrigins=[], ktv
}: {readOnly?: boolean; allowedOrigins?: string[]; ktv?: KtvClient}={}) {
  const rateLimit = createRateLimit(), legacy = createLegacyRoutes(pool);
  const routes: Routes = {...healthRoutes, ...accountRoutes, ...favoriteRoutes, ...libraryRoutes, ...resourceRoutes, ...createKtvRoutes(ktv)};
  const handle = async (request: Request) => {
    const url = new URL(request.url), route = url.pathname;
    const token = readToken(request);
    const handler = routes[route];
    if (!handler && !legacyPaths.has(route)) return null;
    try {
      if (request.method === 'OPTIONS') return json({message:'不支持跨站请求'},403);
      if (!['GET','HEAD'].includes(request.method)) {
        assertWriteOrigin(request, url, allowedOrigins);
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw badRequest('请求必须使用 application/json');
        rateLimit(request,route,route.startsWith('/api/users/') || route === '/api/admin/login' ? 10 : 120);
        if(route === '/api/users/login'){const clone=await readJson(request.clone());rateLimit(request,'account:'+String(clone.username||'').trim().toLowerCase(),5);}
        if (readOnly) throw Object.assign(new Error('正在迁移数据，请稍后再保存'),{status:503});
      }
      const ctx: RouteContext = {pool, readOnly, request, url, route, token, account:()=>resolveActor(pool,token), body:readJson, rateLimit};
      const response = await (handler || legacy)(ctx);
      return response || json({message:'Method not allowed'},405,{'Allow':route==='/api/library'?'GET, PUT, PATCH':'GET, POST'});
    } catch (error) { return apiError(error); }
  };
  return withCors(handle, allowedOrigins);
}
