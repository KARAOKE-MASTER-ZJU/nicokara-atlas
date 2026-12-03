import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow, ScheduleConfig } from "@/modules/schedules/model.js";

/**
 * 停用确认失效的订阅任务，并在 config 中记录失效原因（同时核对 input 未被修改）
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, message, failure, input]`
 * @returns 更新结果
 */
export function disableMissingSubscription(
  db: DatabaseQuery,
  params: [
    id: string,
    message: string | undefined,
    failure: string,
    input: string | undefined,
  ],
) {
  return db.query(
    "UPDATE scheduled_tasks SET enabled=false,requested=false,config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text,'sourceUnavailable',$3::jsonb),updated_at=now() WHERE id=$1 AND kind='subscription' AND config->>'input'=$4",
    params,
  );
}

/**
 * 写入刷新成功的订阅来源元信息，并清除旧的错误、失效及待拉取标记
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, sourceInfo, input]`
 * @returns 更新结果
 */
export function writeSourceInfo(
  db: DatabaseQuery,
  params: [id: string, sourceInfo: string, input: string | undefined],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoError'-'sourceUnavailable'-'sourceInfoPending')||jsonb_build_object('sourceInfo',$2::jsonb),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

/**
 * 写入订阅来源元信息拉取的临时错误提示，并清除待拉取标记
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, message, input]`
 * @returns 更新结果
 */
export function writeSourceInfoError(
  db: DatabaseQuery,
  params: [id: string, message: string | undefined, input: string | undefined],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

/**
 * 按更新时间升序读取一条待补拉来源元信息的订阅任务
 * @param db 支持查询的数据库对象
 * @returns 待刷新元信息的任务查询结果（最多 1 条）
 */
export function readInfoPendingTask(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE kind='subscription' AND config->>'sourceInfoPending'='true' ORDER BY updated_at,id LIMIT 1",
  );
}

/**
 * 按创建时间升序读取全部订阅任务的 ID 与配置
 * @param db 支持查询的数据库对象
 * @returns 订阅任务列表查询结果
 */
export function readAllSubscriptions(db: DatabaseQuery) {
  return db.query<Pick<ScheduleRow, "id" | "config">>(
    "SELECT id,config FROM scheduled_tasks WHERE kind='subscription' ORDER BY created_at",
  );
}

/**
 * 读取订阅调度频率设置
 * @param db 支持查询的数据库对象
 * @returns 查询结果
 */
export function readTiming(db: DatabaseQuery) {
  return db.query<{ value: ScheduleConfig }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-frequency'",
  );
}

/**
 * 读取订阅调度是否启用设置
 * @param db 支持查询的数据库对象
 * @returns 查询结果
 */
export function readSubscriptionsEnabled(db: PoolClient) {
  return db.query<{ value: boolean }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-enabled'",
  );
}

/**
 * 批量标记所有有效且空闲的订阅任务为立即执行
 * @param db 数据库连接池对象
 * @param params 更新参数 `[actor]`（序列化后的操作者 JSON）
 * @returns 被标记为立即执行的任务 ID 列表查询结果
 */
export function requestAllSubscriptions(
  db: PoolClient,
  params: [actor: string],
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET requested=true,actor=$1,updated_at=now() WHERE kind='subscription' AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING id",
    params,
  );
}

/**
 * 批量启用或停用订阅任务并更新下次计划时间（批量启用时跳过已失效来源）
 * @param db 事务内的数据库连接
 * @param enabled 目标启用状态
 * @param nextAt 重新计算的下次执行时间（UTC ISO 字符串）
 * @param actor 序列化后的操作者 JSON
 * @returns 受影响的订阅任务 ID 列表查询结果
 */
export function setAllSubscriptions(
  db: PoolClient,
  enabled: boolean,
  nextAt: string,
  actor: string,
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET enabled=$1,requested=false,next_run_at=$2,actor=$3,updated_at=now() WHERE kind='subscription'" +
      (enabled ? " AND NOT (config ? 'sourceUnavailable')" : "") +
      " RETURNING id",
    [enabled, nextAt, actor],
  );
}

/**
 * 持久化全局订阅任务默认启用状态
 * @param db 事务内的数据库连接
 * @param params 写入参数 `[enabled]`（JSON 布尔字符串）
 * @returns 写入结果
 */
export function writeSubscriptionsEnabled(
  db: PoolClient,
  params: [enabled: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-enabled',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

/**
 * 持久化全局订阅共享的调度频率与时间配置
 * @param db 事务内的数据库连接
 * @param params 写入参数 `[config]`（序列化后的 ScheduleConfig JSON）
 * @returns 写入结果
 */
export function writeSubscriptionTiming(
  db: PoolClient,
  params: [config: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-frequency',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

/**
 * 将全局订阅调度配置同步到时间配置不一致的订阅任务并刷新其下次执行时间
 * @param db 事务内的数据库连接
 * @param params 更新参数 `[config, nextAt]`
 * @returns 更新结果
 */
export function syncSubscriptionTiming(
  db: PoolClient,
  params: [config: string, nextAt: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=config||$1::jsonb,next_run_at=$2,updated_at=now() WHERE kind='subscription' AND (config->>'cadence' IS DISTINCT FROM $1::jsonb->>'cadence' OR config->>'time' IS DISTINCT FROM $1::jsonb->>'time' OR config->>'weekday' IS DISTINCT FROM $1::jsonb->>'weekday')",
    params,
  );
}
