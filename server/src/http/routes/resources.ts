import {createResourceCheck, listResourceChecks, cancelResourceCheck, setResourceCheckPaused} from '../../domains/resources/check-service.js';
import {createResourceJob, latestResourceJob, cancelResourceJob, setResourceJobPaused} from '../../domains/resources/search-service.js';
import {createImportJob, createManualImportJob, listImportReviews, resolveImportReview} from '../../domains/resources/import-service.js';
import {deleteFinishedTasks} from '../../domains/tasks/history.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export const resourceRoutes: Routes = {
  '/api/resource-jobs': async ({pool, request, account, body}) => {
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
  },
  '/api/import-reviews': async ({pool, request, url, account, body}) => {
    if(request.method==='GET'){await account();return json(await listImportReviews(pool,url.searchParams.get('page')||1));}
    if(request.method==='POST'){
      const actor=await account();
      return json(await resolveImportReview(pool,await body(request),actor));
    }
  },
  '/api/resource-checks': async ({pool, request, account, body}) => {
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
};
