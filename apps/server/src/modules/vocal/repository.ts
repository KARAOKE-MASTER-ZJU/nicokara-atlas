import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { VocalJob } from "./model.js";

// vocal_jobs 人声检测任务表的建表与列补齐 DDL
export const vocalJobSchema = `CREATE TABLE IF NOT EXISTS vocal_jobs (
 id text PRIMARY KEY,status text NOT NULL DEFAULT 'queued',items jsonb NOT NULL,actor jsonb,
 completed integer NOT NULL DEFAULT 0,labeled integer NOT NULL DEFAULT 0,review_count integer NOT NULL DEFAULT 0,
 failed integer NOT NULL DEFAULT 0,skipped integer NOT NULL DEFAULT 0,elapsed_seconds double precision NOT NULL DEFAULT 0,
 current_title text,current_phase text,current_seconds double precision NOT NULL DEFAULT 0,current_duration double precision,
 results jsonb NOT NULL DEFAULT '[]',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE vocal_jobs ADD COLUMN IF NOT EXISTS current_attempts integer NOT NULL DEFAULT 0;
 CREATE INDEX IF NOT EXISTS vocal_job_queue ON vocal_jobs(created_at) WHERE status IN ('queued','running','paused');`;

/**
 * 获取人声任务提交事务级咨询锁（key=742911），串行化任务去重与合并入队
 * @param db 事务内的数据库连接
 * @returns 加锁查询结果
 */
export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742911)");
}

/**
 * 加行锁读取所有活跃中（排队/运行/暂停）的人声任务，供新提交条目去重合并
 * @param db 事务内的数据库连接
 * @returns 活跃任务列表查询结果
 */
export function activeForMerge(db: PoolClient) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE status IN ('queued','running','paused') ORDER BY created_at,id FOR UPDATE",
  );
}

/**
 * 更新已有活跃任务的 items 数组（用于追加合并新提交的视频条目）
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, items]`
 * @returns 更新结果
 */
export function replaceItems(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE vocal_jobs SET items=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 插入一条新的人声检测任务记录
 * @param db 事务内的数据库连接
 * @param params 插入参数 `[id, items, actor]`
 * @returns 新插入的任务行查询结果
 */
export function insertJob(
  db: PoolClient,
  params: [id: string, items: string, actor: string],
) {
  return db.query<VocalJob>(
    "INSERT INTO vocal_jobs(id,items,actor) VALUES($1,$2,$3) RETURNING *",
    params,
  );
}

/**
 * 按 ID 读取单条人声检测任务
 * @param db 支持查询的数据库对象
 * @param params 查询参数 `[id]`
 * @returns 任务行查询结果
 */
export function readJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<VocalJob>("SELECT * FROM vocal_jobs WHERE id=$1", params);
}

/**
 * 列出最近 12 条人声检测任务（活跃任务置顶，其余按创建时间倒序）
 * @param db 支持查询的数据库对象
 * @returns 任务列表查询结果
 */
export function listJobs(db: DatabaseQuery) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs ORDER BY CASE WHEN status IN ('queued','running','paused') THEN 0 ELSE 1 END,created_at DESC LIMIT 12",
  );
}

/**
 * 取消处于活跃状态（排队/运行/暂停）的人声检测任务
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id]`
 * @returns 取消后的任务行查询结果
 */
export function cancelActiveJob(db: DatabaseQuery, params: [id: string]) {
  return db.query<VocalJob>(
    "UPDATE vocal_jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running','paused') RETURNING *",
    params,
  );
}

/**
 * 按 ID 加行级排他锁读取任务行，用于结果提交事务内校验游标
 * @param db 事务内的数据库连接
 * @param params 查询参数 `[id]`
 * @returns 锁定到的任务行查询结果
 */
export function lockJob(db: PoolClient, params: [id: string]) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 推进任务已完成游标、累加各结局计数与耗时，并清空当前条目进度与中断尝试计数
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, labeled, review, failed, skipped, seconds, results]`
 * @returns 更新结果
 */
export function finishItem(
  db: PoolClient,
  params: [
    id: string,
    labeled: number,
    review: number,
    failed: number,
    skipped: number,
    seconds: number,
    results: string,
  ],
) {
  return db.query(
    "UPDATE vocal_jobs SET completed=completed+1,labeled=labeled+$2,review_count=review_count+$3,failed=failed+$4,skipped=skipped+$5,elapsed_seconds=elapsed_seconds+$6,results=results||$7::jsonb,current_attempts=0,current_title=NULL,current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 暂停或恢复人声检测任务；手动暂停时同时清零 current_attempts 以便恢复后重新计数
 * @param db 支持查询的数据库对象
 * @param paused true 为暂停，false 为恢复排队
 * @param params 更新参数 `[id]`
 * @returns 更新后的任务行查询结果
 */
export function setPause(
  db: DatabaseQuery,
  paused: boolean,
  params: [id: string],
) {
  return db.query<VocalJob>(
    paused
      ? "UPDATE vocal_jobs SET status='paused',current_attempts=0,updated_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *"
      : "UPDATE vocal_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='paused' RETURNING *",
    params,
  );
}

/**
 * 尝试获取人声队列 worker 会话级咨询锁（key=742912），保证同时仅有一个检测 worker 运行
 * @param db 独占数据库连接（锁绑定到该会话连接）
 * @returns 包含 `locked` 布尔标志的查询结果
 */
export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742912) AS locked",
  );
}

/**
 * 按创建时间升序读取下一条待执行或待断点续跑的人声检测任务
 * @param db 支持查询的数据库对象
 * @returns 任务行查询结果（最多 1 条）
 */
export function readNextJob(db: DatabaseQuery) {
  return db.query<VocalJob>(
    "SELECT * FROM vocal_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

/**
 * 将任务当前阶段标记为等待系统可用内存（memory-wait）
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id]`
 * @returns 更新结果
 */
export function markMemoryWait(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET current_phase='memory-wait',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",
    params,
  );
}

/**
 * 将排队中或续跑的任务置为 running 状态
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id]`
 * @returns 更新结果
 */
export function startJob(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET status='running',updated_at=now() WHERE id=$1 AND status IN ('queued','running')",
    params,
  );
}

/**
 * 当已完成数达到条目总数时将任务标记为 completed 并清空当前处理阶段
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id]`
 * @returns 更新结果
 */
export function completeJobIfDone(db: DatabaseQuery, params: [id: string]) {
  return db.query(
    "UPDATE vocal_jobs SET status='completed',current_title=NULL,current_phase=NULL,updated_at=now() WHERE id=$1 AND status='running' AND completed>=jsonb_array_length(items)",
    params,
  );
}

/**
 * 仅读取指定任务的当前状态字段，供处理过程中的高频轮询校验使用
 * @param db 支持查询的数据库对象
 * @param params 查询参数 `[id]`
 * @returns 包含 `status` 字段的查询结果
 */
export function readStatus(db: DatabaseQuery, params: [id: string]) {
  return db.query<{ status: VocalJob["status"] }>(
    "SELECT status FROM vocal_jobs WHERE id=$1",
    params,
  );
}

/**
 * 记录当前条目开始新一轮尝试：递增 current_attempts 并将阶段切换为 download
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, title]`
 * @returns 更新结果
 */
export function startAttempt(
  db: DatabaseQuery,
  params: [id: string, title: string],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_attempts=current_attempts+1,current_title=$2,current_phase='download',current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 将当前条目阶段切换为 inference 并记录音频总时长
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, duration]`
 * @returns 更新结果
 */
export function startInference(
  db: DatabaseQuery,
  params: [id: string, duration: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_phase='inference',current_duration=$2,updated_at=now() WHERE id=$1 AND status='running'",
    params,
  );
}

/**
 * 写入当前条目的实时推理进度秒数（同时核对 completed 游标防止覆写下一条）
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, seconds, completed]`
 * @returns 更新结果
 */
export function writeProgress(
  db: DatabaseQuery,
  params: [id: string, seconds: number, completed: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_seconds=$2,updated_at=now() WHERE id=$1 AND status='running' AND completed=$3",
    params,
  );
}

/**
 * 优雅停机（SIGTERM）时退还当前条目已计入的 1 次尝试计数，并清空进行中阶段字段
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, completed]`（核对游标避免误退下一条）
 * @returns 更新结果
 */
export function refundInterruptedAttempt(
  db: DatabaseQuery,
  params: [id: string, completed: number],
) {
  return db.query(
    "UPDATE vocal_jobs SET current_attempts=GREATEST(current_attempts-1,0),current_phase=NULL,current_seconds=0,current_duration=NULL,updated_at=now() WHERE id=$1 AND completed=$2 AND status='running'",
    params,
  );
}

/**
 * 释放人声队列 worker 会话级咨询锁（key=742912）
 * @param db 持有锁的数据库连接
 * @returns 解锁查询结果
 */
export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742912)");
}

/**
 * 幂等执行人声检测任务表建表与迁移 DDL
 * @param db 支持查询的数据库对象
 * @returns 执行结果
 */
export function ensureVocalSchema(db: DatabaseQuery) {
  return db.query(vocalJobSchema);
}
