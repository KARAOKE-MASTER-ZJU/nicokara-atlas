import {createKtvClient} from '../../domains/ktv/client.js';
import {createKtvBatch, readKtvBatch, resumeKtvBatch} from '../../domains/ktv/batch-service.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export function createKtvRoutes(ktv=createKtvClient()): Routes {
  return {
    '/api/ktv/room': async ({request, url, route, rateLimit}) => {
      if(request.method==='GET'){
        rateLimit(request,route,60);
        const room=await ktv.readRoom(url.searchParams.get('roomId'),url.searchParams.get('uuid'));
        return json({roomId:room.roomId,uuid:room.uuid,queuedCount:room.queuedCount});
      }
    },
    '/api/ktv/song': async ({request, body}) => {
      if(request.method==='POST')return json(await ktv.add(await body(request)));
    },
    '/api/ktv/batches': async ({pool, request, url, route, body, rateLimit}) => {
      if(request.method==='POST'){const input=await body(request);return json(input.action==='resume'?await resumeKtvBatch(pool,input):await createKtvBatch(pool,input,ktv),202);}
      if(request.method==='GET'){rateLimit(request,route,120);return json(await readKtvBatch(pool,url.searchParams.get('id')));}
    }
  };
}
