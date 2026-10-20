import {createPool} from '../../server/db/database.mjs';
import {refreshSubscriptionInfo} from '../../server/schedules/subscription-info.mjs';
const pool=createPool();
try{
 const rows=(await pool.query("SELECT id,config FROM scheduled_tasks WHERE kind='subscription' ORDER BY created_at")).rows;
 for(const row of rows)console.log(JSON.stringify(await refreshSubscriptionInfo(pool,row)));
}finally{await pool.end();}
