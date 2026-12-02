import {createPool} from '#atlas-server/dist/db/database.js';
import {refreshSubscriptionInfo} from '#atlas-server/dist/domains/schedules/subscription-info.js';
const pool=createPool();
try{
 const rows=(await pool.query("SELECT id,config FROM scheduled_tasks WHERE kind='subscription' ORDER BY created_at")).rows;
 for(const row of rows)console.log(JSON.stringify(await refreshSubscriptionInfo(pool,row)));
}finally{await pool.end();}
