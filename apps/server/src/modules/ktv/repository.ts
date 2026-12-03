import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { BatchRow } from "./model.js";

// 批量点歌任务表、待处理队列部分索引及兼容列迁移 SQL
export const ktvBatchSchema = `CREATE TABLE IF NOT EXISTS ktv_batches(
 id uuid PRIMARY KEY,items jsonb NOT NULL,status text NOT NULL DEFAULT 'queued',
 completed integer NOT NULL DEFAULT 0,succeeded integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0,results jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS ktv_batch_queue ON ktv_batches(created_at) WHERE status IN ('queued','running');
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS item_attempts jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE ktv_batches ADD COLUMN IF NOT EXISTS resource_error jsonb;`;

/**
 * 按批次 ID 查询单条批量点歌任务记录
 * @param db 数据库查询对象
 * @param params 包含批次 ID 的参数数组
 * @returns 查询结果集
 */
export function readBatch(db: DatabaseQuery, params: [id: string | null]) {
  return db.query<BatchRow>("SELECT * FROM ktv_batches WHERE id=$1", params);
}

/**
 * 获取事务级咨询锁（742917），串行化新批次的幂等查重与活跃队列上限检查
 * @param db 事务内的数据库连接
 * @returns 锁获取查询结果
 */
export function lockSubmissions(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742917)");
}

/**
 * 统计当前未完成的活跃批次数量（queued / running / awaiting_confirmation）
 * @param db 事务内的数据库连接
 * @returns 包含活跃数量 n 的查询结果
 */
export function activeCount(db: PoolClient) {
  return db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM ktv_batches WHERE status IN ('queued','running','awaiting_confirmation')",
  );
}

/**
 * 插入一条新的排队中批量点歌任务并返回完整记录
 * @param db 事务内的数据库连接
 * @param params 批次 ID 与序列化后的歌曲列表 JSON
 * @returns 新建的批次行查询结果
 */
export function insertBatch(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query<BatchRow>(
    "INSERT INTO ktv_batches(id,items) VALUES($1,$2) RETURNING *",
    params,
  );
}

/**
 * 在事务内对指定批次行加 FOR UPDATE 排他锁，防止与恢复操作并发冲突
 * @param db 事务内的数据库连接
 * @param params 包含批次 ID 的参数数组
 * @returns 加锁后的批次行查询结果
 */
export function lockBatch(db: PoolClient, params: [id: string]) {
  return db.query<BatchRow>(
    "SELECT * FROM ktv_batches WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 恢复等待确认的批次：写回已标记 skipResourceCheck 的歌曲列表，清空报错并重新入队
 * @param db 事务内的数据库连接
 * @param params 批次 ID 与更新后的歌曲列表 JSON
 * @returns 更新查询结果
 */
export function resumeWithoutCheck(
  db: PoolClient,
  params: [id: string, items: string],
) {
  return db.query(
    "UPDATE ktv_batches SET items=$2,resource_error=NULL,status='queued',updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 跳过当前资源校验失败的歌曲：追加失败结果、推进计数，若已处理完最后一首则流转为 completed
 * @param db 事务内的数据库连接
 * @param params 批次 ID 与单条失败结果 JSON 数组
 * @returns 更新查询结果
 */
export function skipRejectedSong(
  db: PoolClient,
  params: [id: string, result: string],
) {
  return db.query(
    "UPDATE ktv_batches SET resource_error=NULL,completed=completed+1,failed=failed+1,results=results||$2::jsonb,status=CASE WHEN completed+1>=jsonb_array_length(items) THEN 'completed' ELSE 'queued' END,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 非阻塞尝试获取会话级咨询锁（742918），保证多进程下同时只有一个执行器推进点歌
 * @param db 独立持有的数据库连接
 * @returns 包含 locked 布尔值的查询结果
 */
export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742918) AS locked",
  );
}

/**
 * 按创建时间升序读取队列中最早一条 queued 或 running 状态的批次
 * @param db 持有执行器锁的数据库连接
 * @returns 批次行查询结果
 */
export function readNextBatch(db: PoolClient) {
  return db.query<BatchRow>(
    "SELECT * FROM ktv_batches WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1",
  );
}

/**
 * 将已完成全部条目的批次状态收尾标记为 completed
 * @param db 数据库连接
 * @param params 包含批次 ID 的参数数组
 * @returns 更新查询结果
 */
export function completeBatch(db: PoolClient, params: [id: string]) {
  return db.query(
    "UPDATE ktv_batches SET status='completed',updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 持久化一批歌曲的执行结果、累加进度计数，并在全部完成时自动将状态切换为 completed
 * @param db 数据库连接
 * @param params 依次为批次 ID、完成增量、成功增量、失败增量及结果 JSON 数组
 * @returns 更新查询结果
 */
export function checkpoint(
  db: PoolClient,
  params: [
    id: string,
    finished: number,
    succeeded: number,
    failed: number,
    results: string,
  ],
) {
  return db.query(
    "UPDATE ktv_batches SET completed=completed+$2,succeeded=succeeded+$3,failed=failed+$4,attempts=0,results=results||$5::jsonb,status=CASE WHEN completed+$2>=jsonb_array_length(items) THEN 'completed' ELSE 'running' END,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 标记批次为运行中并持久化各曲目下标的累计尝试次数
 * @param db 数据库连接
 * @param params 批次 ID 与序列化后的 item_attempts JSON
 * @returns 更新查询结果
 */
export function markRunning(
  db: PoolClient,
  params: [id: string, attempts: string],
) {
  return db.query(
    "UPDATE ktv_batches SET status='running',attempts=0,item_attempts=$2::jsonb,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 将批次暂停为 awaiting_confirmation 状态，保存待用户确认的资源校验错误信息
 * @param db 数据库连接
 * @param params 批次 ID 与序列化后的 resource_error JSON
 * @returns 更新查询结果
 */
export function askForConfirmation(
  db: PoolClient,
  params: [id: string, error: string],
) {
  return db.query(
    "UPDATE ktv_batches SET status='awaiting_confirmation',resource_error=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 释放批量点歌执行器的会话级咨询锁（742918）
 * @param db 持有该锁的数据库连接
 * @returns 解锁查询结果
 */
export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742918)");
}
