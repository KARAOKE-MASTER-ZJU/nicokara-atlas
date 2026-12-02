import type { Pool, PoolClient } from "pg";
import type { Actor } from "../accounts/model.js";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { ScheduleConfig, ScheduleRow, TaskKind } from "./model.js";
import * as repository from "./repository.js";
import { randomUUID } from "node:crypto";
import { transaction } from "../../infra/db/database.js";
import { recordActivity } from "../accounts/repository.js";
import { detectImportSource, parseImportSource } from "@atlas/bilibili";

export { scheduleSchema } from "./repository.js";
const invalid = (message: string) =>
  Object.assign(Error(message), { status: 400 });
type ScheduleInput = {
  kind: TaskKind;
  name?: unknown;
  config?: Partial<ScheduleConfig>;
  id?: string | null;
  sharedTiming?: unknown;
  scope?: unknown;
  action: string;
};

export function validateSchedule(value: unknown) {
  const input = value as ScheduleInput;
  if (!input || typeof input !== "object") throw invalid("定时任务格式不正确");
  const { kind } = input;
  if (!["scan", "metadata", "subscription"].includes(kind))
    throw invalid("请选择任务类型");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name))
    throw invalid("任务名称应为 1 到 80 个字符");
  const cfg = input.config || {},
    cadence = cfg.cadence;
  if (!["daily", "weekly"].includes(cadence!))
    throw invalid("请选择每天或每周执行");
  const time = cfg.time || "00:00";
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw invalid("执行时间格式不正确");
  const weekday = cfg.weekday ?? 1;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
    throw invalid("请选择星期");
  const config: ScheduleConfig = { cadence: cadence!, time, weekday };
  if (kind === "metadata") {
    if (!["bandori", "llfans", "fuji"].includes(cfg.source!))
      throw invalid("请选择已有元数据来源");
    config.source = cfg.source;
  }
  if (kind === "subscription") {
    if (typeof cfg.input !== "string" || cfg.input.length > 2000)
      throw invalid("请输入收藏夹、合集、UP 主空间链接或 UID");
    let source;
    try {
      source = detectImportSource(cfg.input.trim());
      parseImportSource(source.kind, source.input);
    } catch (error) {
      throw invalid((error as Error).message);
    }
    if (!["favorite", "season", "series", "uploader"].includes(source.kind))
      throw invalid("订阅仅支持 Bilibili 收藏夹、合集或 UP 主全部视频");
    config.input = source.input;
    config.sourceKind = source.kind;
  }
  return { name, kind, config };
}
// All calendar times are Beijing time; execution hosts may use a different zone.
export function nextScheduleTime(
  config: ScheduleConfig,
  after: Date | string | number = new Date(),
) {
  const now = new Date(after).getTime();
  if (!Number.isFinite(now)) throw Error("Invalid schedule date");
  const local = new Date(now + 8 * 3600000);
  if (config.cadence === "hourly") {
    local.setUTCMinutes(0, 0, 0);
    local.setUTCHours(local.getUTCHours() + 1);
  } else {
    const [hour, minute] = config.time.split(":").map(Number);
    local.setUTCHours(hour, minute, 0, 0);
    if (config.cadence === "weekly")
      local.setUTCDate(
        local.getUTCDate() + ((config.weekday - local.getUTCDay() + 7) % 7),
      );
    if (local.getTime() - 8 * 3600000 <= now)
      local.setUTCDate(
        local.getUTCDate() + (config.cadence === "weekly" ? 7 : 1),
      );
  }
  return new Date(local.getTime() - 8 * 3600000).toISOString();
}
export const publicSchedule = ({ actor, requested, ...row }: ScheduleRow) =>
  row;
export async function listSchedules(pool: DatabaseQuery) {
  return {
    tasks: (await repository.listTasks(pool)).rows.map(publicSchedule),
    subscriptionTiming: (await repository.readTiming(pool)).rows[0]?.value || {
      cadence: "daily",
      time: "05:00",
      weekday: 1,
    },
  };
}
export async function saveSchedule(
  pool: Pool,
  valueToSave: unknown,
  actor: Actor,
) {
  const input = valueToSave as ScheduleInput;
  if (input?.sharedTiming === true) {
    if (input.kind !== "subscription")
      throw invalid("统一时间仅适用于收藏集订阅");
    const checked = validateSchedule({
      name: "订阅收藏集更新",
      kind: "metadata",
      config: { ...input.config, source: "fuji" },
    }).config;
    const config = {
      cadence: checked.cadence,
      time: checked.time,
      weekday: checked.weekday,
    };
    return transaction(pool, async (client) => {
      await repository.lockEdits(client);
      await setSubscriptionTiming(client, config);
      await recordActivity(client, actor, "schedule.subscription-timing", {
        config,
      });
      return { success: true, config };
    });
  }
  const value = validateSchedule(input);
  if (!input.id && value.kind !== "subscription")
    throw invalid("资源扫描和数据库更新为固定任务，请编辑已有配置");
  if (
    input.id != null &&
    (typeof input.id !== "string" || input.id.length > 100)
  )
    throw invalid("任务 ID 无效");
  if (value.kind === "subscription") {
    // Persist the work before responding; the scheduler resolves upstream metadata.
    value.config.sourceInfoPending = true;
  }
  return transaction(pool, async (client) => {
    await repository.lockEdits(client);
    if (value.kind === "subscription") {
      const common: ScheduleConfig = (await repository.readTiming(client))
        .rows[0]?.value || { cadence: "daily", time: "05:00", weekday: 1 };
      Object.assign(value.config, common);
    }
    const id = input.id || randomUUID();
    let row;
    if (input.id) {
      const old = (await repository.lockTask(client, [id])).rows[0];
      if (!old) throw Object.assign(Error("定时任务不存在"), { status: 404 });
      if (
        old.kind !== value.kind ||
        (old.kind === "metadata" && old.config.source !== value.config.source)
      )
        throw invalid("固定任务类型和更新来源不能修改");
      if (["running", "submitted"].includes(old.last_status ?? ""))
        throw Object.assign(Error("请等待本次执行结束后再编辑任务"), {
          status: 409,
        });
      if (
        old.config.input === value.config.input &&
        !value.config.sourceInfo &&
        old.config.sourceInfo
      )
        value.config.sourceInfo = old.config.sourceInfo;
      row = (
        await repository.updateTask(client, [
          id,
          value.name,
          value.kind,
          JSON.stringify(value.config),
          JSON.stringify(actor),
          nextScheduleTime(value.config),
        ])
      ).rows[0];
    } else {
      if (Number((await repository.countTasks(client)).rows[0].count) >= 100)
        throw invalid("最多配置 100 个定时任务");
      const enabled =
        (await repository.readSubscriptionsEnabled(client)).rows[0]?.value !==
        false;
      row = (
        await repository.insertTask(client, [
          id,
          value.name,
          value.kind,
          JSON.stringify(value.config),
          JSON.stringify(actor),
          nextScheduleTime(value.config),
          enabled,
        ])
      ).rows[0];
    }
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
  if (input.scope === "subscriptions") {
    if (!["enable", "disable", "run"].includes(input.action))
      throw invalid("收藏集统一操作无效");
    return transaction(pool, async (client) => {
      await repository.lockEdits(client);
      const common: ScheduleConfig = (await repository.readTiming(client))
        .rows[0]?.value || { cadence: "daily", time: "05:00", weekday: 1 };
      const rows =
        input.action === "run"
          ? (
              await repository.requestAllSubscriptions(client, [
                JSON.stringify(actor),
              ])
            ).rows
          : (
              await repository.setAllSubscriptions(
                client,
                input.action === "enable",
                [
                  input.action === "enable",
                  nextScheduleTime(common),
                  JSON.stringify(actor),
                ],
              )
            ).rows;
      if (input.action !== "run")
        await repository.writeSubscriptionsEnabled(client, [
          JSON.stringify(input.action === "enable"),
        ]);
      await recordActivity(
        client,
        actor,
        "schedule.subscriptions." + input.action,
        { count: rows.length },
      );
      return { success: true, count: rows.length };
    });
  }
  if (typeof input.id !== "string" || !input.id || input.id.length > 100)
    throw invalid("任务 ID 无效");
  if (!["enable", "disable", "run", "delete"].includes(input.action))
    throw invalid("操作无效");
  return transaction(pool, async (client) => {
    const row = (await repository.lockTask(client, [input.id!])).rows[0];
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
export async function seedMetadataSchedules(pool: Pool) {
  return transaction(pool, async (client) => {
    await repository.lockEdits(client);
    const common: ScheduleConfig = (await repository.readTiming(client)).rows[0]
      ?.value || { cadence: "daily", time: "05:00", weekday: 1 };
    await setSubscriptionTiming(client, common);
    await repository.renameDefaultBandori(client);
    for (const [source, name, weekday] of [
      ["bandori", "BanG Dream! 歌曲数据库同步", 1],
      ["llfans", "Love Live! 数据库更新", 2],
      ["fuji", "偶像大师数据库更新", 3],
    ] as const) {
      const config: ScheduleConfig = {
        source,
        cadence: "weekly",
        weekday,
        time: "05:00",
      };
      await repository.seedMetadataTask(client, [
        "default-" + source,
        name,
        JSON.stringify(config),
        nextScheduleTime(config),
        source,
      ]);
    }
    const config: ScheduleConfig = {
      cadence: "weekly",
      weekday: 0,
      time: "05:00",
    };
    await repository.seedDefaultScan(client, [
      JSON.stringify(config),
      nextScheduleTime(config),
    ]);
    const migrated = (await repository.readLegacyTimingMarker(client)).rows
      .length;
    if (!migrated) {
      const tasks = (await repository.lockTimingRows(client)).rows;
      for (const task of tasks) {
        const config: ScheduleConfig = {
          ...task.config,
          time: "05:00",
          cadence:
            task.config.cadence === "hourly" ? "daily" : task.config.cadence,
        };
        await repository.migrateTaskTime(client, [
          task.id,
          JSON.stringify(config),
          nextScheduleTime(config),
        ]);
      }
      await setSubscriptionTiming(client, {
        ...common,
        time: "05:00",
        cadence: common.cadence === "hourly" ? "daily" : common.cadence,
      });
      await repository.markTimingMigrated(client);
    }
  });
}
async function setSubscriptionTiming(
  client: PoolClient,
  config: ScheduleConfig,
) {
  await repository.writeSubscriptionTiming(client, [JSON.stringify(config)]);
  await repository.syncSubscriptionTiming(client, [
    JSON.stringify(config),
    nextScheduleTime(config),
  ]);
}
