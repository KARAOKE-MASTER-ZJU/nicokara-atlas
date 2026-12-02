import {controlSchedule, listSchedules, saveSchedule} from '../../domains/schedules/service.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export const scheduleRoutes: Routes = {
  '/api/schedules': async ({pool, request, account, body}) => {
    const actor=await account();
    if(request.method==='GET')return json(await listSchedules(pool));
    if(request.method==='POST'){
      const input=await body(request);
      return json(input.action&&input.action!=='save'?await controlSchedule(pool,input,actor):await saveSchedule(pool,input,actor));
    }
  }
};
