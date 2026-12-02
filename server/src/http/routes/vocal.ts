import {deleteFinishedTasks} from '../../domains/tasks/history.js';
import {createVocalJob, listVocalJobs, cancelVocalJob, setVocalJobPaused} from '../../domains/vocal/service.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export const vocalRoutes: Routes = {
  '/api/vocal-jobs': async ({pool, request, account, body}) => {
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
