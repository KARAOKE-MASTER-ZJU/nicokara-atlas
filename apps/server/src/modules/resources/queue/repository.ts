import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { JobStatus } from "@/infra/jobs/model.js";
import type { ResourceJob } from "./model.js";

// 资源队列任务表结构及演进列定义（搜索与导入共用，通过部分唯一索引保证同时仅有一个 running 任务）
export const resourceJobSchema = `CREATE TABLE IF NOT EXISTS resource_search_jobs (
 id text PRIMARY KEY, status text NOT NULL, track_ids jsonb NOT NULL,
 completed integer NOT NULL DEFAULT 0, added integer NOT NULL DEFAULT 0,
 current_title text, failures jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_not_before timestamptz;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS retry_completed integer NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS resource_track_ids jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS attribution_counts jsonb NOT NULL DEFAULT '{}';
 DROP INDEX IF EXISTS one_active_resource_job;
 CREATE UNIQUE INDEX IF NOT EXISTS one_running_resource_job ON resource_search_jobs ((true)) WHERE status='running';`;

/**
 * 获取资源队列提交事务级咨询锁，串行化并发提交与任务合并
 * @param db 事务内的数据库连接
 */
export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742901)");
}

/**
 * 按 ID 读取单个资源任务
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 * @returns 查询结果
 */
export function readJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE id=$1",
    params,
  );
}

/**
 * 按运行中、排队中、暂停中的优先级列出所有活跃任务
 * @param db 数据库查询对象
 * @returns 活跃任务列表查询结果
 */
export function readActiveJobs(db: DatabaseQuery) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running','paused') ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created_at,id",
  );
}

/**
 * 读取最近创建的一条资源任务
 * @param db 数据库查询对象
 * @returns 最近任务的查询结果
 */
export function readLastJob(db: DatabaseQuery) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs ORDER BY created_at DESC,id DESC LIMIT 1",
  );
}

/**
 * 取消处于活跃状态的资源任务
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 * @returns 被取消的任务行查询结果
 */
export function cancelActiveJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<ResourceJob>(
    "UPDATE resource_search_jobs SET status='cancelled',current_title=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

/**
 * 切换资源任务的暂停与恢复状态，并清空自动重试冷却时间
 * @param db 数据库查询对象
 * @param paused 为 true 时暂停任务，为 false 时重新入队
 * @param params 任务 ID 参数元组
 * @returns 更新后的任务行查询结果
 */
export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<ResourceJob>(
    paused
      ? "UPDATE resource_search_jobs SET status='paused',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}

/**
 * 尝试获取资源队列执行器的会话级非阻塞咨询锁
 * @param db 用于持有执行租约的独立数据库连接
 * @returns 是否成功加锁的查询结果
 */
export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742902) AS locked",
  );
}

/**
 * 读取下一条可执行任务（优先接管 running，其次按创建顺序取 queued 或已到期的自动暂停任务）
 * @param db 持有执行租约的数据库连接
 * @param params 当前 ISO 时间戳参数元组
 * @returns 候选任务的查询结果
 */
export function readNextJob(db: PoolClient, params: [now: string]) {
  return db.query<ResourceJob>(
    "SELECT * FROM resource_search_jobs WHERE status IN ('queued','running') OR (status='paused' AND retry_not_before<=$1) ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END,created_at,id LIMIT 1",
    params,
  );
}

/**
 * 将已过自动暂停冷却期的任务恢复为排队状态
 * @param db 数据库连接
 * @param params 任务 ID 与当前时间参数元组
 * @returns 成功恢复的任务 ID 查询结果
 */
export function resumeDueJob(
  db: PoolClient,
  params: [id: string, now: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET status='queued',retry_not_before=NULL,updated_at=now() WHERE id=$1 AND status='paused' AND retry_not_before<=$2 RETURNING id",
    params,
  );
}

/**
 * 将排队中或运行中的任务标记为运行状态
 * @param db 数据库连接
 * @param params 任务 ID 参数元组
 * @returns 成功认领的任务 ID 查询结果
 */
export function markRunning(db: PoolClient, params: [id: string]) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",
    params,
  );
}

/**
 * 查询任务当前状态（不加锁，供轮询监控使用）
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 * @returns 状态查询结果
 */
export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_search_jobs WHERE id=$1",
    params,
  );
}

/**
 * 仅在任务仍处于运行状态时更新当前处理标题
 * @param db 数据库查询对象
 * @param params 任务 ID 与标题参数元组
 * @returns 更新成功的任务 ID 查询结果
 */
export function setRunningTitle(
  db: DatabaseQuery,
  params: [id: string, title: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_search_jobs SET current_title=$2,updated_at=now() WHERE id=$1 AND status='running' RETURNING id",
    params,
  );
}

/**
 * 在写结果短事务中行锁任务状态，确保先锁任务行再锁曲库行
 * @param db 事务内的数据库连接
 * @param params 任务 ID 参数元组
 * @returns 加锁后的状态查询结果
 */
export function lockStatus(db: PoolClient, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_search_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 释放资源队列执行器的会话级咨询锁
 * @param db 持有执行租约的数据库连接
 */
export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742902)");
}
