const tables={resource:'resource_search_jobs',check:'resource_check_jobs',vocal:'vocal_jobs'};

export async function deleteFinishedTasks(pool,kind,ids) {
  const table=tables[kind];
  if(!table||!Array.isArray(ids)||!ids.length||ids.length>5000||ids.some(id=>typeof id!=='string'||!id||id.length>200))throw Object.assign(Error('任务 ID 无效'),{status:400});
  // Atomic status predicate prevents a stale close request from deleting work
  // that has been resumed. Missing/deleted IDs are safe to submit again.
  const result=await pool.query(`DELETE FROM ${table} WHERE id=ANY($1::text[]) AND status IN ('completed','cancelled'${kind==='resource'?",'failed'":''}) RETURNING id`,[[...new Set(ids)]]);
  const protectedTasks=await pool.query(`SELECT id FROM ${table} WHERE id=ANY($1::text[]) AND status IN ('queued','running','paused')`,[ids]);
  return {success:true,deletedIds:result.rows.map(row=>row.id),protectedIds:protectedTasks.rows.map(row=>row.id)};
}
