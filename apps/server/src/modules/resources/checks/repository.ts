import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { JobStatus } from "@/infra/jobs/model.js";
import type { CheckJob } from "./model.js";

// 资源可用性检查任务表结构及活跃队列索引定义
export const resourceCheckSchema = `CREATE TABLE IF NOT EXISTS resource_check_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,checked integer NOT NULL DEFAULT 0,
 unavailable integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,
 current_title text,last_error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS resource_check_queue ON resource_check_jobs(created_at) WHERE status IN ('queued','running','paused');
 ALTER TABLE resource_check_jobs ADD COLUMN IF NOT EXISTS elapsed_seconds double precision NOT NULL DEFAULT 0;`;

/**
 * 获取检查任务提交的事务级咨询锁，串行化并发提交与分组去重合并
 * @param db 事务内的数据库连接
 */
export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742914)");
}

/**
 * 按创建顺序锁住所有活跃检查任务，供提交合并使用
 * @param db 事务内的数据库连接
 * @returns 加行锁后的活跃检查任务列表查询结果
 */
export function activeForMerge(db: PoolClient) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE",
  );
}

/**
 * 更新检查任务的分组条目列表
 * @param db 事务内的数据库连接
 * @param params 任务 ID 与更新后分组列表 JSON 参数元组
 */
export function replaceItems(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE resource_check_jobs SET items=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 插入一条新的排队资源检查任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID、检查分组 JSON、提交者 JSON 参数元组
 * @returns 新插入的任务记录查询结果
 */
export function insertCheck(
  db: PoolClient,
  params: [id: string, items: string, actor: string],
) {
  return db.query<CheckJob>(
    "INSERT INTO resource_check_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *",
    params,
  );
}

/**
 * 按 ID 读取单条资源检查任务
 * @param db 事务内的数据库连接
 * @param params 任务 ID 参数元组
 * @returns 任务记录查询结果
 */
export function readCheck(db: PoolClient, params: [id: string]) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE id=$1",
    params,
  );
}

/**
 * 列出最近的资源检查任务（活跃任务排在前面，最多返回 12 条）
 * @param db 数据库查询对象
 * @returns 检查任务列表查询结果
 */
export function listChecks(db: DatabaseQuery) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12",
  );
}

/**
 * 取消处于活跃状态的资源检查任务
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 * @returns 被取消的任务记录查询结果
 */
export function cancelCheck(db: DatabaseQuery, params: [id: string]) {
  return db.query<CheckJob>(
    "UPDATE resource_check_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

/**
 * 在批量提交短事务中行锁检查任务行，保证先锁任务行再锁曲库行
 * @param db 事务内的数据库连接
 * @param params 任务 ID 参数元组
 * @returns 加锁后的检查任务记录查询结果
 */
export function lockCheck(db: PoolClient, params: [id: string]) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 累加本批次已提交的分组游标、检查结果统计与耗时，若已全部完成则同步置为 completed
 * @param db 事务内的数据库连接
 * @param params 任务 ID、分组推进数、有效数、失效数、失败数、跳过数、最近错误与耗时参数元组
 */
export function completeWindow(
  db: PoolClient,
  params: [
    id: string,
    groups: number,
    checked: number,
    unavailable: number,
    failed: number,
    skipped: number,
    lastError: string | null,
    seconds: number,
  ],
) {
  return db.query(
    "UPDATE resource_check_jobs SET completed=completed+$2,checked=checked+$3,unavailable=unavailable+$4,failed=failed+$5,skipped=skipped+$6,last_error=$7,elapsed_seconds=elapsed_seconds+$8,current_title=NULL,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE status END,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 查询检查任务当前状态（不加锁，供执行窗口定期检查暂停/取消使用）
 * @param db 数据库查询对象
 * @param params 任务 ID 参数元组
 * @returns 状态查询结果
 */
export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: JobStatus }>(
    "SELECT status FROM resource_check_jobs WHERE id=$1",
    params,
  );
}

/**
 * 尝试获取资源检查执行器的会话级非阻塞咨询锁
 * @param db 持有执行租约的独立数据库连接
 * @returns 是否成功加锁的查询结果
 */
export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742915) AS locked",
  );
}

/**
 * 读取下一条排队中或运行中的资源检查任务
 * @param db 持有执行租约的数据库连接
 * @returns 候选检查任务的查询结果
 */
export function readNextCheck(db: PoolClient) {
  return db.query<CheckJob>(
    "SELECT * FROM resource_check_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

/**
 * 认领检查任务并将其置为运行状态，同时更新当前处理的稿件标题
 * @param db 持有执行租约的数据库连接
 * @param params 任务 ID 与当前标题参数元组
 * @returns 成功认领的任务 ID 查询结果
 */
export function claimCheck(
  db: PoolClient,
  params: [id: string, title: string],
) {
  return db.query<{ id: string }>(
    "UPDATE resource_check_jobs SET status='running',current_title=$2,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING id",
    params,
  );
}

/**
 * 释放资源检查执行器的会话级咨询锁
 * @param db 持有执行租约的数据库连接
 */
export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742915)");
}

/**
 * 切换资源检查任务的暂停与恢复排队状态
 * @param db 数据库查询对象
 * @param paused 为 true 时暂停，为 false 时重新入队
 * @param params 任务 ID 参数元组
 * @returns 更新后的检查任务查询结果
 */
export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<CheckJob>(
    paused
      ? "UPDATE resource_check_jobs SET status='paused',updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE resource_check_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}
