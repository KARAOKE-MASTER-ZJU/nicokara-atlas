import {listSchedules,saveSchedule,controlSchedule} from '../schedules/schedules.mjs';
import {deleteFinishedTasks} from '../tasks/task-history.mjs';
import {createVocalJob,listVocalJobs,cancelVocalJob,setVocalJobPaused} from '../vocal/vocal-jobs.mjs';
import {json} from '../dist/http/response.js';

export const legacyPaths = new Set(['/api/schedules','/api/vocal-jobs']);

export function createLegacyRoutes(pool) {
  return async ({request, route, account, body}) => {
    if(route==='/api/schedules'){
      const actor=await account();
      if(request.method==='GET')return json(await listSchedules(pool));
      if(request.method==='POST'){
        const input=await body(request);
        return json(input.action&&input.action!=='save'?await controlSchedule(pool,input,actor):await saveSchedule(pool,input,actor));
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
