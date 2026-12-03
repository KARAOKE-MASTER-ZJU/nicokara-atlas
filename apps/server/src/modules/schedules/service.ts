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

const publicSchedule = ({ actor, requested, ...row }: ScheduleRow) => row;
type Definition = ReturnType<typeof validateSchedule>;

export async function listSchedules(db: DatabaseQuery) {
  const { rows } = await repository.listTasks(db);
  return {
    tasks: rows.map(publicSchedule),
    subscriptionTiming: await readSubscriptionTiming(db),
  };
}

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
  if (old.last_status === "running" || old.last_status === "submitted") {
    throw Object.assign(Error("请等待本次执行结束后再编辑任务"), {
      status: 409,
    });
  }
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

async function insertDefinition(
  client: PoolClient,
  id: string,
  value: Definition,
  actor: Actor,
) {
  if (Number((await repository.countTasks(client)).rows[0].count) >= 100)
    throw invalid("最多配置 100 个定时任务");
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

export async function saveSchedule(pool: Pool, payload: unknown, actor: Actor) {
  const input = payload as ScheduleInput;
  if (input?.sharedTiming === true) {
    if (input.kind !== "subscription")
      throw invalid("统一时间仅适用于收藏集订阅");
    return changeSubscriptionTiming(pool, input.config ?? {}, actor);
  }
  const value = validateSchedule(input);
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
      // Persist the pending lookup before replying: the scheduler can restart independently.
      value.config.sourceInfoPending = true;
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

export async function controlSchedule(
  pool: Pool,
  payload: unknown,
  actor: Actor,
) {
  const input = payload as ScheduleInput;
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
    if (
      row.config.sourceUnavailable &&
      ["enable", "run"].includes(input.action)
    )
      throw invalid("来源已失效，请移除该订阅或更换来源链接。");
    if (input.action === "delete" && row.kind !== "subscription")
      throw invalid("固定任务不可删除，可暂停或编辑执行时间");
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
