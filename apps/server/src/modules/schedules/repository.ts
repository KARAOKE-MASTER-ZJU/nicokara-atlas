import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleConfig, ScheduleRow } from "./model.js";

// 定时任务表 scheduled_tasks 与全局调度设置表 schedule_settings 的建表 DDL
export const scheduleSchema = `CREATE TABLE IF NOT EXISTS scheduled_tasks (
 id text PRIMARY KEY,name text NOT NULL,kind text NOT NULL,config jsonb NOT NULL,
 enabled boolean NOT NULL DEFAULT true,actor jsonb,next_run_at timestamptz NOT NULL,
 requested boolean NOT NULL DEFAULT false,last_run_at timestamptz,last_status text,
 last_result jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(next_run_at) WHERE enabled;
 CREATE TABLE IF NOT EXISTS schedule_settings (key text PRIMARY KEY);
 ALTER TABLE schedule_settings ADD COLUMN IF NOT EXISTS value jsonb;`;

/**
 * 按创建时间升序列出全部定时任务
 * @param db 支持查询的数据库对象
 * @returns 定时任务列表查询结果
 */
export function listTasks(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks ORDER BY created_at,id",
  );
}

// 锁定调度任务编辑，防止并发修改
// 742951 是一个随机选择的数字，用于生成一个唯一的 advisory lock key，确保在同一时间只有一个事务可以获得锁，从而避免多个事务同时修改调度任务，导致数据不一致或冲突。
// TODO: 这个锁定机制可能会导致性能问题，尤其是在高并发环境下，因为它会阻塞其他事务的执行，直到当前事务完成。可以考虑使用更细粒度的锁定策略，或者在应用层面实现乐观锁，以减少对数据库的锁定需求。
// 另外，项目文档缺少这个锁定数字的选择说明
export function lockEdits(db: PoolClient) {
  return db.query("SELECT pg_advisory_xact_lock(742951)");
}

/**
 * 按任务 ID 加行级排他锁读取定时任务，防止并发编辑或控制冲突
 * @param db 事务内的数据库连接
 * @param params 查询参数 `[id]`
 * @returns 锁定到的任务行查询结果
 */
export function lockTask(db: PoolClient, params: [id: string]) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE id=$1 FOR UPDATE",
    params,
  );
}

/**
 * 更新已有定时任务的名称、类型、配置、操作者及下次计划执行时间
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, name, kind, config, actor, nextAt]`
 * @returns 更新后的任务行查询结果
 */
export function updateTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    kind: string,
    config: string,
    actor: string,
    nextAt: string,
  ],
) {
  return db.query<ScheduleRow>(
    "UPDATE scheduled_tasks SET name=$2,kind=$3,config=$4,actor=$5,next_run_at=$6,updated_at=now() WHERE id=$1 RETURNING *",
    params,
  );
}

/**
 * 统计当前已创建的定时任务总数（用于校验 100 条上限）
 * @param db 事务内的数据库连接
 * @returns 包含 `count` 的查询结果
 */
export function countTasks(db: PoolClient) {
  return db.query<{ count: string }>(
    "SELECT count(*) AS count FROM scheduled_tasks",
  );
}

/**
 * 插入一条新的定时任务记录
 * @param db 事务内的数据库连接
 * @param params 插入参数 `[id, name, kind, config, actor, nextAt, enabled]`
 * @returns 新插入的任务行查询结果
 */
export function insertTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    kind: string,
    config: string,
    actor: string,
    nextAt: string,
    enabled: boolean,
  ],
) {
  return db.query<ScheduleRow>(
    "INSERT INTO scheduled_tasks(id,name,kind,config,actor,next_run_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
    params,
  );
}

/**
 * 按 ID 删除指定定时任务
 * @param db 事务内的数据库连接
 * @param params 删除参数 `[id]`
 * @returns 删除结果
 */
export function deleteTask(db: PoolClient, params: [id: string]) {
  return db.query("DELETE FROM scheduled_tasks WHERE id=$1", params);
}

/**
 * 标记指定定时任务为立即请求执行，并记录触发操作者
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, actor]`
 * @returns 更新结果
 */
export function requestTask(
  db: PoolClient,
  params: [id: string, actor: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET requested=true,actor=$2,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 启用或停用指定定时任务，重置手动请求标记并刷新下次计划时间
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, enabled, nextAt, actor]`
 * @returns 更新结果
 */
export function setTaskEnabled(
  db: PoolClient,
  params: [id: string, enabled: boolean, nextAt: string, actor: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET enabled=$2,requested=false,next_run_at=$3,actor=$4,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 将历史默认 BanG Dream! 元数据任务名称迁移为当前规范名称
 * @param db 事务内的数据库连接
 * @returns 更新结果
 */
export function renameDefaultBandori(db: PoolClient) {
  return db.query(
    "UPDATE scheduled_tasks SET name='BanG Dream! 歌曲数据库同步',updated_at=now() WHERE kind='metadata' AND config->>'source'='bandori' AND name='BanG Dream! 数据库更新'",
  );
}

/**
 * 幂等初始化指定数据源的默认元数据同步任务（同来源已存在时跳过）
 * @param db 事务内的数据库连接
 * @param params 初始化参数 `[id, name, config, nextAt, source]`
 * @returns 插入结果
 */
export function seedMetadataTask(
  db: PoolClient,
  params: [
    id: string,
    name: string,
    config: string,
    nextAt: string,
    source: string,
  ],
) {
  return db.query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at) SELECT $1,$2,'metadata',$3,$4 WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='metadata' AND config->>'source'=$5) ON CONFLICT DO NOTHING",
    params,
  );
}

/**
 * 幂等初始化默认资源有效性扫描任务（默认停用，已存在 scan 任务时跳过）
 * @param db 事务内的数据库连接
 * @param params 初始化参数 `[config, nextAt]`
 * @returns 插入结果
 */
export function seedDefaultScan(
  db: PoolClient,
  params: [config: string, nextAt: string],
) {
  return db.query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at,enabled) SELECT 'default-scan','资源有效性扫描','scan',$1,$2,false WHERE NOT EXISTS (SELECT 1 FROM scheduled_tasks WHERE kind='scan') ON CONFLICT DO NOTHING",
    params,
  );
}

/**
 * 检查统一 05:00 调度时间历史迁移标记是否已写入
 * @param db 事务内的数据库连接
 * @returns 迁移标记查询结果
 */
export function readLegacyTimingMarker(db: PoolClient) {
  return db.query<{ key: string }>(
    "SELECT key FROM schedule_settings WHERE key='unified-0500-v1'",
  );
}

/**
 * 加行锁读取所有定时任务的 ID 与配置，供一次性时间迁移使用
 * @param db 事务内的数据库连接
 * @returns 全部任务的 ID 与配置查询结果
 */
export function lockTimingRows(db: PoolClient) {
  return db.query<{ id: string; config: ScheduleConfig }>(
    "SELECT id,config FROM scheduled_tasks FOR UPDATE",
  );
}

/**
 * 更新单条任务迁移后的配置及重新计算的下次执行时间
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[id, config, nextAt]`
 * @returns 更新结果
 */
export function migrateTaskTime(
  db: PoolClient,
  params: [id: string, config: string, nextAt: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=$2,next_run_at=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 写入统一 05:00 调度时间迁移完成标记，避免重复迁移
 * @param db 事务内的数据库连接
 * @returns 插入结果
 */
export function markTimingMigrated(db: PoolClient) {
  return db.query(
    "INSERT INTO schedule_settings(key) VALUES('unified-0500-v1') ON CONFLICT DO NOTHING",
  );
}
