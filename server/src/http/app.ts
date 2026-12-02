import {METHODS} from 'node:http';
import Fastify, {LogController} from 'fastify';
import type {FastifyPluginAsync} from 'fastify';
import type {Pool} from 'pg';
import type {KtvClient} from '../domains/ktv/client.js';
import {fetchBilibili} from '../domains/resources/search-runtime.js';
import {createRouteHandler} from './api.js';
import {fetchAsset} from './assets.js';
import type {Routes} from './context.js';
import {corsPreflight} from './cors.js';
import {logFault} from './logging.js';
import {requestLimits} from './request-body.js';
import {requestError} from './response.js';
import {accountRoutes} from './routes/accounts.js';
import {favoriteRoutes} from './routes/favorites.js';
import {healthRoutes} from './routes/health.js';
import {createKtvRoutes} from './routes/ktv.js';
import {libraryRoutes} from './routes/library.js';
import {resourceRoutes} from './routes/resources.js';
import {scheduleRoutes} from './routes/schedules.js';
import {vocalRoutes} from './routes/vocal.js';
import {configureRequestParser,fetchRequest,routingPath,sendResponse} from './transport.js';

function domainPlugin(routes: Routes, wrap: ReturnType<typeof createRouteHandler>): FastifyPluginAsync {
  return async app=>{
    for(const [url,route] of Object.entries(routes)){
      const handle=wrap(route);
      app.all(url,async (request,reply)=>sendResponse(reply,await handle(fetchRequest(request))));
    }
  };
}

export function createHttpApp(pool: Pool,{readOnly=false,allowedOrigins=[],ktv,logger=true}: {
  readOnly?: boolean;
  allowedOrigins?: string[];
  ktv?: KtvClient;
  logger?: boolean;
}={}){
  const app=Fastify({
    logger:logger?{level:'info',redact:{paths:['req','res','err'],remove:true}}:false,
    logController:new LogController({disableRequestLogging:true}),
    requestIdHeader:false,
    requestTimeout:30000,
    keepAliveTimeout:5000,
    bodyLimit:requestLimits.decoded,
    exposeHeadRoutes:false,
    return503OnClosing:false,
    ajv:{customOptions:{coerceTypes:false,removeAdditional:false,useDefaults:false}},
    rewriteUrl:routingPath
  });
  app.server.headersTimeout=15000;
  // Use Node's existing 400/408/431 wire replies for malformed HTTP.
  // Fastify's installed clientError listener would replace them with JSON.
  app.server.removeAllListeners('clientError');
  for(const method of METHODS){
    if(!app.supportedMethods.includes(method))app.addHttpMethod(method,{hasBody:true});
  }
  configureRequestParser(app);
  app.setErrorHandler((error,_request,reply)=>{
    logFault(app.log,'HTTP request failed',error);
    if(!reply.raw.destroyed)return sendResponse(reply,requestError(error));
  });

  const wrap=createRouteHandler(pool,{readOnly,allowedOrigins,reportError:error=>logFault(app.log,'API request failed',error)});
  for(const routes of [healthRoutes,accountRoutes,favoriteRoutes,libraryRoutes,resourceRoutes,createKtvRoutes(ktv),scheduleRoutes,vocalRoutes]){
    app.register(domainPlugin(routes,wrap));
  }

  const fallback=(request: Request)=>corsPreflight(request,allowedOrigins)??fetchAsset(request);
  app.register(async bili=>{
    const route=async (request: Request)=>{
      const preflight=corsPreflight(request,allowedOrigins);
      if(preflight)return preflight;
      return await fetchBilibili(request,{waitUntil(promise){promise.catch(error=>logFault(app.log,'Bilibili cache write failed',error));}})??await fetchAsset(request);
    };
    for(const url of ['/api/bilibili-search','/api/bilibili-collection','/api/bilibili-source']){
      bili.all(url,async (request,reply)=>sendResponse(reply,await route(fetchRequest(request))));
    }
  });

  app.setNotFoundHandler(async (request,reply)=>sendResponse(reply,await fallback(fetchRequest(request))));
  return app;
}
