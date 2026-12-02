import {createResourceCheck,listResourceChecks,cancelResourceCheck,setResourceCheckPaused} from '../resources/resource-check.mjs';
import {listSchedules,saveSchedule,controlSchedule} from '../schedules/schedules.mjs';
import {deleteFinishedTasks} from '../tasks/task-history.mjs';
import {createResourceJob,latestResourceJob,cancelResourceJob,setResourceJobPaused} from '../resources/resource-jobs.mjs';
import {createImportJob,createManualImportJob,listImportReviews,resolveImportReview} from '../resources/import-jobs.mjs';
import {createKtvClient} from '../ktv/ktv.mjs';
import {createKtvBatch,readKtvBatch,resumeKtvBatch} from '../ktv/ktv-batches.mjs';
import {createVocalJob,listVocalJobs,cancelVocalJob,setVocalJobPaused} from '../vocal/vocal-jobs.mjs';
import {json} from '../dist/http/response.js';

export const legacyPaths = new Set([
  '/api/schedules','/api/resource-checks','/api/vocal-jobs','/api/ktv/room',
  '/api/ktv/song','/api/ktv/batches','/api/import-reviews','/api/resource-jobs'
]);

export function createLegacyRoutes(pool, ktv = createKtvClient()) {
  return async ({request, url, route, account, body, rateLimit}) => {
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
  };
}
