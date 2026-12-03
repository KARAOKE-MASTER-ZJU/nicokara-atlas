import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow } from "./model.js";
import * as repository from "./repository.js";
import { readSubscriptionsEnabled } from "./subscriptions/repository.js";
import { randomUUID } from "node:crypto";
import { transaction } from "@/infra/db/database.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import {
  invalid,
  nextScheduleTime,
  validateSchedule,
} from "./configuration.js";
import type { ScheduleInput } from "./configuration.js";
import {
  changeSubscriptionTiming,
  controlSubscriptions,
  readSubscriptionTiming,
} from "./subscriptions/settings.js";

// 对外返回任务行时剔除内部字段 actor 与 requested
const publicSchedule = ({ actor, requested, ...row }: ScheduleRow) => row;
type Definition = ReturnType<typeof validateSchedule>;

/**
 * 查询全部定时任务及订阅共享的调度时间配置
 * @param db 支持查询的数据库对象
 * @returns 脱敏后的任务列表与订阅统一调度配置
 */
export async function listSchedules(db: DatabaseQuery) {
  const { rows } = await repository.listTasks(db);
  return {
    tasks: rows.map(publicSchedule),
    subscriptionTiming: await readSubscriptionTiming(db),
  };
}

/**
 * 在事务中校验并更新已存在的定时任务定义
 * @param client 事务内的数据库连接
 * @param id 待更新的任务 ID
 * @param value 校验后的任务定义
 * @param actor 操作者信息
 * @returns 更新后的任务行
 */
async function updateDefinition(
  client: PoolClient,
  id: string,
  value: Definition,
  actor: Actor,
) {
  const {
    rows: [old],
  } = await repository.lockTask(client, [id]);
  if (!old) throw Object.assign(Error("定时任务不存在"), { status: 404 });
  if (
    old.kind !== value.kind ||
    (old.kind === "metadata" && old.config.source !== value.config.source)
  ) {
    throw invalid("固定任务类型和更新来源不能修改");
  }
  // 任务正在执行或已提交队列时禁止编辑，避免状态与配置错位
  if (old.last_status === "running" || old.last_status === "submitted") {
    throw Object.assign(Error("请等待本次执行结束后再编辑任务"), {
      status: 409,
    });
  }
  // 订阅链接未变化时复用已有来源元信息快照，避免前端短暂空白
  if (
    old.config.input === value.config.input &&
    !value.config.sourceInfo &&
    old.config.sourceInfo
  ) {
    value.config.sourceInfo = old.config.sourceInfo;
  }
  const {
    rows: [row],
  } = await repository.updateTask(client, [
    id,
    value.name,
    value.kind,
    JSON.stringify(value.config),
    JSON.stringify(actor),
    nextScheduleTime(value.config),
  ]);
  return row;
}

/**
 * 在事务中校验数量上限并插入新的订阅定时任务
 * @param client 事务内的数据库连接
 * @param id 新任务 ID
 * @param value 校验后的任务定义
 * @param actor 操作者信息
 * @returns 新插入的任务行
 */
async function insertDefinition(
  client: PoolClient,
  id: string,
  value: Definition,
  actor: Actor,
) {
  if (Number((await repository.countTasks(client)).rows[0].count) >= 100)
    throw invalid("最多配置 100 个定时任务");
  // 新建订阅任务继承当前的全局订阅启用状态
  const enabled =
    (await readSubscriptionsEnabled(client)).rows[0]?.value !== false;
  const {
    rows: [row],
  } = await repository.insertTask(client, [
    id,
    value.name,
    value.kind,
    JSON.stringify(value.config),
    JSON.stringify(actor),
    nextScheduleTime(value.config),
    enabled,
  ]);
  return row;
}

/**
 * 创建或更新定时任务，也支持通过 sharedTiming 统一修改订阅调度时间
 * @param pool 数据库连接池
 * @param payload 接口请求体
 * @param actor 操作者信息
 * @returns 保存后的任务对象（或统一时间修改结果）
 */
export async function saveSchedule(pool: Pool, payload: unknown, actor: Actor) {
  const input = payload as ScheduleInput;
  // sharedTiming=true 时走收藏集订阅统一执行时间分支
  if (input?.sharedTiming === true) {
    if (input.kind !== "subscription")
      throw invalid("统一时间仅适用于收藏集订阅");
    return changeSubscriptionTiming(pool, input.config ?? {}, actor);
  }
  const value = validateSchedule(input);
  // 扫描与元数据同步属于系统固定任务，只允许编辑不允许新建
  if (!input.id && value.kind !== "subscription")
    throw invalid("资源扫描和数据库更新为固定任务，请编辑已有配置");
  if (
    input.id != null &&
    (typeof input.id !== "string" || input.id.length > 100)
  )
    throw invalid("任务 ID 无效");
  return transaction(pool, async (client) => {
    await repository.lockEdits(client);
    if (value.kind === "subscription") {
      // 在返回响应前持久化待拉取标记，确保调度进程独立重启后仍会补拉元信息
      value.config.sourceInfoPending = true;
      // 订阅任务强制对齐全局订阅调度时间
      Object.assign(value.config, await readSubscriptionTiming(client));
    }
    const id = input.id || randomUUID();
    const row = input.id
      ? await updateDefinition(client, id, value, actor)
      : await insertDefinition(client, id, value, actor);
    await recordActivity(client, actor, "schedule.save", { id, ...value });
    return publicSchedule(row);
  });
}

/**
 * 控制单条定时任务（启用、停用、立即执行、删除），或批量控制全部订阅任务
 * @param pool 数据库连接池
 * @param payload 控制请求体（含 scope / id / action）
 * @param actor 操作者信息
 * @returns 控制操作结果
 */
export async function controlSchedule(
  pool: Pool,
  payload: unknown,
  actor: Actor,
) {
  const input = payload as ScheduleInput;
  // scope=subscriptions 时转发到收藏集批量控制逻辑
  if (input.scope === "subscriptions")
    return controlSubscriptions(pool, input.action, actor);
  const id = input.id;
  if (typeof id !== "string" || !id || id.length > 100)
    throw invalid("任务 ID 无效");
  if (!["enable", "disable", "run", "delete"].includes(input.action))
    throw invalid("操作无效");
  return transaction(pool, async (client) => {
    const row = (await repository.lockTask(client, [id])).rows[0];
    if (!row) throw Object.assign(Error("定时任务不存在"), { status: 404 });
    // 已确认来源失效的订阅不允许重新启用或立即执行
    if (
      row.config.sourceUnavailable &&
      ["enable", "run"].includes(input.action)
    )
      throw invalid("来源已失效，请移除该订阅或更换来源链接。");
    if (input.action === "delete" && row.kind !== "subscription")
      throw invalid("固定任务不可删除，可暂停或编辑执行时间");
    // 正在执行或已提交队列的任务不可重复触发或删除
    if (
      ["run", "delete"].includes(input.action) &&
      ["running", "submitted"].includes(row.last_status ?? "")
    )
      throw Object.assign(Error("本次任务仍在执行，请稍后操作"), {
        status: 409,
      });
    if (input.action === "delete")
      await repository.deleteTask(client, [row.id]);
    else if (input.action === "run")
      await repository.requestTask(client, [row.id, JSON.stringify(actor)]);
    else
      await repository.setTaskEnabled(client, [
        row.id,
        input.action === "enable",
        nextScheduleTime(row.config),
        JSON.stringify(actor),
      ]);
    await recordActivity(client, actor, "schedule." + input.action, {
      id: row.id,
    });
    return { success: true };
  });
}
