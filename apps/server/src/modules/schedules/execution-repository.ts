import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow, QueueJob, QueueTable } from "./model.js";

/**
 * 查询所有处于已提交（等待队列结束）状态的定时任务
 * @param db 支持查询的数据库对象
 * @returns 已提交任务列表查询结果
 */
export function readSubmittedTasks(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE last_status='submitted'",
  );
}

/**
 * 批量读取关联后台队列任务的当前状态（资源搜索队列同时返回失败详情）
 * @param db 支持查询的数据库对象
 * @param table 队列数据表名
 * @param params 查询参数 `[ids]`
 * @returns 队列任务状态列表查询结果
 */
export function readQueueStates(
  db: DatabaseQuery,
  table: QueueTable,
  params: [ids: string[]],
) {
  return db.query<QueueJob>(
    `SELECT status${table === "resource_search_jobs" ? ",failures" : ""} FROM ${table} WHERE id=ANY($1::text[])`,
    params,
  );
}

/**
 * 回写已提交任务的最终队列执行结果（仅当仍处于 submitted 状态时更新）
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, status, result]`
 * @returns 更新结果
 */
export function writeSubmittedResult(
  db: DatabaseQuery,
  params: [id: string, status: string, result: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1 AND last_status='submitted'",
    params,
  );
}

/**
 * 按优先级读取一条到期或被手动请求执行的任务
 * @param db 支持查询的数据库对象
 * @param skipMetadata 是否跳过元数据采集任务
 * @returns 待认领任务查询结果（最多 1 条，手动请求优先于定时到期）
 */
export function readDueTask(db: DatabaseQuery, skipMetadata: boolean) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE (requested OR (enabled AND next_run_at<=now())) AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted')" +
      (skipMetadata ? " AND kind<>'metadata'" : "") +
      " ORDER BY requested DESC,next_run_at,id LIMIT 1",
  );
}

/**
 * 原子认领任务：复核可执行条件、置为 running 并推进下次计划时间
 * @param db 支持查询的数据库对象
 * @param params 认领参数 `[id, nextAt]`
 * @returns 成功认领时返回更新后的任务行
 */
export function claimTask(
  db: DatabaseQuery,
  params: [id: string, nextAt: string],
) {
  return db.query<ScheduleRow>(
    "UPDATE scheduled_tasks SET requested=false,last_status='running',last_run_at=now(),last_result=NULL,next_run_at=$2,updated_at=now() WHERE id=$1 AND (requested OR (enabled AND next_run_at<=now())) AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING *",
    params,
  );
}

/**
 * 写入定时任务本次执行的最终状态与结果摘要
 * @param db 支持查询的数据库对象
 * @param params 更新参数 `[id, status, result]`
 * @returns 更新结果
 */
export function writeTaskResult(
  db: DatabaseQuery,
  params: [id: string, status: string, result: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status=$2,last_result=$3,updated_at=now() WHERE id=$1",
    params,
  );
}

/**
 * 尝试获取调度器进程级会话咨询锁（key=742950），保证多实例下仅有一个调度循环生效
 * @param db 独占数据库连接（锁绑定到该会话连接）
 * @returns 包含 `locked` 布尔标志的查询结果
 */
export function tryRunnerLock(db: PoolClient) {
  return db.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(742950) AS locked",
  );
}

/**
 * 服务启动恢复：将上次进程异常退出遗留的 running 任务标记为 failed
 * @param db 支持查询的数据库对象
 * @returns 更新结果
 */
export function recoverInterruptedTasks(db: DatabaseQuery) {
  return db.query(
    "UPDATE scheduled_tasks SET last_status='failed',last_result='{\"summary\":\"服务重启中断了本次触发，可立即执行重试。\"}' WHERE last_status='running'",
  );
}

/**
 * 释放调度器进程级咨询锁（key=742950）
 * @param db 持有锁的数据库连接
 * @returns 解锁查询结果
 */
export function releaseRunnerLock(db: PoolClient) {
  return db.query("SELECT pg_advisory_unlock(742950)");
}
