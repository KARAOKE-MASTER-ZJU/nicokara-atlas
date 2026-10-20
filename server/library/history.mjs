import {transaction} from '../db/database.mjs';

export const historyPolicy={maxSnapshots:100,maxBytes:256*1024*1024,backgroundIntervalSeconds:600};
export const historySchema=`CREATE INDEX IF NOT EXISTS library_history_saved_at ON library_history(saved_at DESC,version);`;

// Writers already hold the main library row lock. Use the database clock so
// background throttling also works across workers and process restarts.
export async function saveHistorySnapshot(client,version,data,{background=false}={}) {
  const result=background
    ? await client.query(`INSERT INTO library_history(version,data) SELECT $1,$2::jsonb
        WHERE NOT EXISTS (SELECT 1 FROM library_history WHERE saved_at > now() - ($3 * interval '1 second'))
        ON CONFLICT DO NOTHING`,[version,data,historyPolicy.backgroundIntervalSeconds])
    : await client.query('INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[version,data]);
  return result.rowCount>0;
}

export async function pruneHistory(pool) {
  return transaction(pool,async client=>{
    await client.query("SET LOCAL statement_timeout = '30s'");
    const lock=await client.query('SELECT pg_try_advisory_xact_lock(742916) AS locked');
    if(!lock.rows[0]?.locked)return 0;
    const result=await client.query(`WITH ranked AS (
      SELECT version,row_number() OVER (ORDER BY saved_at DESC,version) AS position,
      sum(pg_column_size(data)::bigint) OVER (ORDER BY saved_at DESC,version ROWS UNBOUNDED PRECEDING) AS bytes
      FROM library_history
    ) DELETE FROM library_history h USING ranked r WHERE h.version=r.version
      AND r.position>1 AND (r.position>$1 OR r.bytes>$2)`,[historyPolicy.maxSnapshots,historyPolicy.maxBytes]);
    return result.rowCount;
  });
}

export function startHistoryRetention(pool,{intervalMs=60000,onError=error=>console.warn('History retention:',error.message)}={}) {
  let busy=false;
  const tick=async()=>{if(busy)return;busy=true;try{await pruneHistory(pool);}catch(error){onError(error);}finally{busy=false;}};
  void tick();
  const timer=setInterval(tick,intervalMs);timer.unref?.();return timer;
}
