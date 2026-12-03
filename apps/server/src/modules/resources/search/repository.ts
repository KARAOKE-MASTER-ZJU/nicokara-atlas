import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ResourceJob } from "@/modules/resources/queue/model.js";

/**
 * 累加搜索任务的待人工核对数量并更新归属分类统计
 * @param db 事务内的数据库连接
 * @param params 任务 ID、新增待核对数、归属统计 JSON 参数元组
 */
export function writeAttribution(
  db: PoolClient,
  params: [id: string, pending: number, counts: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET pending=pending+$2,attribution_counts=$3 WHERE id=$1",
    params,
  );
}

/**
 * 查询给定分 P 标识中已存在于人工核对表的记录 ID
 * @param db 事务内的数据库连接
 * @param params 分 P 标识数组参数元组
 * @returns 已存在核对记录的 ID 查询结果
 */
export function reviewedResourceIds(db: PoolClient, params: [ids: string[]]) {
  return db.query<{ id: string }>(
    "SELECT id FROM resource_import_reviews WHERE id=ANY($1::text[])",
    params,
  );
}

/**
 * 按运行/暂停优先、创建时间升序锁住所有活跃任务，供搜索提交合并规划使用
 * @param db 事务内的数据库连接
 * @returns 加行锁后的活跃任务列表查询结果
 */
export function activeForMerge(db: PoolClient) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE WHEN status IN ('running','paused') THEN 0 ELSE 1 END,created_at,id FOR UPDATE",
  );
}

/**
 * 替换可合并搜索任务的歌曲 ID 列表
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与新歌曲列表 JSON 参数元组
 * @returns 更新后的任务记录查询结果
 */
export function replaceTracks(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET track_ids=$2,updated_at=now() WHERE id=$1 RETURNING *",
    params,
  );
}

/**
 * 取消已被合并进主任务的排队搜索任务
 * @param db 事务内的数据库连接
 * @param params 被合并任务 ID 参数元组
 * @returns 被取消的任务记录查询结果
 */
export function cancelMergedJob(db: PoolClient, params: [id: string]) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status='queued' RETURNING *",
    params,
  );
}

/**
 * 更新搜索任务中各歌曲对应的提交者映射
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与提交者映射 JSON 参数元组
 */
export function updateTrackActors(
  db: PoolClient,
  params: [id: string, trackActors: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET track_actors=$2 WHERE id=$1",
    params,
  );
}

/**
 * 插入一条新的排队搜索任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与歌曲列表 JSON 参数元组
 * @returns 新插入的任务记录查询结果
 */
export function insertSearch(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query<ResourceJob>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at) VALUES($1,'queued',$2,'[]',clock_timestamp()) RETURNING *",
    params,
  );
}

/**
 * 为新建搜索任务写入主提交者与逐曲提交者映射
 * @param db 事务内的数据库连接
 * @param params 任务 ID、主提交者 JSON、逐曲提交者 JSON 参数元组
 */
export function updateActorAndTracks(
  db: PoolClient,
  params: [id: string, actor: string, trackActors: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET actor=$2,track_actors=$3 WHERE id=$1",
    params,
  );
}

/**
 * 累加搜索任务的已耗时（秒），用于估算剩余时间
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与本次耗时（秒）参数元组
 */
export function addElapsed(
  db: PoolClient,
  params: [id: string, seconds: number],
) {
  return db.query(
    "UPDATE resource_search_jobs SET elapsed_seconds=elapsed_seconds+$2 WHERE id=$1",
    params,
  );
}

/**
 * 记录本任务已扫描曲目中当前拥有资源的歌曲 ID 列表
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与歌曲 ID 列表 JSON 参数元组
 */
export function setResourceTrackIds(
  db: PoolClient,
  params: [id: string, tracks: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET resource_track_ids=$2 WHERE id=$1",
    params,
  );
}

/**
 * 提交单首歌曲搜索成功后的游标进度、新增资源数，并清除该歌曲旧的失败记录
 * @param db 事务内的数据库连接
 * @param params 任务 ID、新已完成数、新增资源数、歌曲 ID 参数元组
 */
export function completeSearchStep(
  db: PoolClient,
  params: [id: string, cursor: number, added: number, trackId: string],
) {
  return db.query(
    "UPDATE resource_search_jobs SET completed=$2,added=added+$3,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$4),'[]'::jsonb),updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 在部分结果落库时累加搜索任务的新增资源计数
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与新增数量参数元组
 */
export function addSearchResources(
  db: PoolClient,
  params: [id: string, count: number],
) {
  return db.query(
    "UPDATE resource_search_jobs SET added=added+$2 WHERE id=$1",
    params,
  );
}

/**
 * 记录单曲搜索失败原因并更新游标；若给出冷却截止时间则同步自动暂停任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID、更新后游标、歌曲 ID、失败条目 JSON、自动恢复时间参数元组
 */
export function recordSearchFailure(
  db: PoolClient,
  params: [
    id: string,
    cursor: number,
    trackId: string,
    failures: string,
    until: string | null,
  ],
) {
  return db.query(
    "UPDATE resource_search_jobs SET completed=$2,failures=COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(failures) f WHERE f->>'trackId'<>$3),'[]'::jsonb) || $4::jsonb,current_title=NULL,retry_not_before=$5,status=CASE WHEN $5::timestamptz IS NOT NULL THEN 'paused' ELSE status END,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 当主列表与重试列表均已处理完毕且仍处于运行状态时，将搜索任务标记为已完成
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 */
export function completeJobIfDone(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE resource_search_jobs SET status='completed',current_title=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(track_ids) AND retry_completed>=COALESCE(jsonb_array_length(retry_track_ids),0)",
    params,
  );
}

/**
 * 为元数据更新新增的歌曲直接插入一条新的搜索任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID、歌曲列表 JSON、系统操作者 JSON、逐曲操作者 JSON 参数元组
 * @returns 新任务 ID 查询结果
 */
export function queueNewMetadataSongs(
  db: PoolClient,
  params: [id: string, tracks: string, actor: string, trackActors: string],
) {
  return db.query<{ id: string }>(
    "INSERT INTO resource_search_jobs(id,status,track_ids,resource_track_ids,created_at,actor,track_actors) VALUES($1,'queued',$2,'[]',clock_timestamp(),$3,$4) RETURNING id",
    params,
  );
}
