import {AdaptiveSearchPolicy,createBilibiliClient,createResponseCache} from '@atlas/bilibili';

const cache=createResponseCache({maxEntries:100});
export let bilibili=createBilibiliClient();
export const searchPolicyStatus=()=>bilibili.policy.snapshot();
export const fetchBilibili=(request,io)=>bilibili.fetch(request,{cache,...io});
// Upstream descriptions can contain NUL; PostgreSQL jsonb rejects it.
// Keep valid Unicode, including supplementary characters and literal escapes.
export function serializeSearchJson(data){
 return JSON.stringify(data,(_key,value)=>typeof value==='string'?value.toWellFormed().replace(/\u0000/g,''):value);
}
export async function initializeSearchRuntime(pool,policyOptions){
 await pool.query(`CREATE TABLE IF NOT EXISTS search_runtime_state(id text PRIMARY KEY,data jsonb NOT NULL);
 CREATE TABLE IF NOT EXISTS search_request_cache(key text PRIMARY KEY,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());`);
 const state=(await pool.query("SELECT data FROM search_runtime_state WHERE id='adaptive-v1'")).rows[0]?.data;
 const policy=new AdaptiveSearchPolicy({...policyOptions,state,save:async data=>{await pool.query("INSERT INTO search_runtime_state(id,data) VALUES('adaptive-v1',$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",[JSON.stringify(data)]);}});
 const storage={
  get:async key=>(await pool.query("SELECT data FROM search_request_cache WHERE key=$1 AND updated_at>now()-interval '7 days'",[key])).rows[0]?.data,
  put:async(key,data)=>{await pool.query('INSERT INTO search_request_cache(key,data) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET data=EXCLUDED.data,updated_at=now()',[key,serializeSearchJson(data)]);},
  delete:async key=>{await pool.query('DELETE FROM search_request_cache WHERE key=$1',[key]);}
 };
 bilibili=createBilibiliClient({policy,storage});
}
