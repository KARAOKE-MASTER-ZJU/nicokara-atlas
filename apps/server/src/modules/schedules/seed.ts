import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import type { ScheduleConfig } from "./model.js";
import { nextScheduleTime } from "./configuration.js";
import {
  setSubscriptionTiming,
  readSubscriptionTiming,
} from "./subscriptions/settings.js";
import * as repository from "./repository.js";

/**
 * 初始化系统内置的元数据同步、资源扫描定时任务，并执行一次性历史时间配置迁移
 * @param pool 数据库连接池
 * @returns 完成初始化与迁移的事务 Promise（无返回值）
 */
export async function seedMetadataSchedules(pool: Pool) {
  return transaction(pool, async (client) => {
    // 锁定调度任务编辑，防止并发修改
    await repository.lockEdits(client);
    // 读取现有的订阅调度配置
    const common = await readSubscriptionTiming(client);
    // 确保持久化订阅全局调度配置，并同步已有订阅任务
    await setSubscriptionTiming(client, common);
    await repository.renameDefaultBandori(client);
    // 按周错峰初始化三类元数据同步任务（周一至周三 05:00）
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
    // 初始化默认资源有效性扫描任务（周日 05:00，默认停用）
    const config: ScheduleConfig = {
      cadence: "weekly",
      weekday: 0,
      time: "05:00",
    };
    await repository.seedDefaultScan(client, [
      JSON.stringify(config),
      nextScheduleTime(config),
    ]);
    await migrateLegacyTiming(client, common);
  });
}

/**
 * 一次性历史迁移：将旧版任务及全局订阅配置统一调整到 05:00，并将已废弃的 hourly 周期降级为 daily
 * @param client 事务内的数据库连接
 * @param common 迁移前读取的全局订阅调度配置
 */
async function migrateLegacyTiming(client: PoolClient, common: ScheduleConfig) {
  // 已存在迁移标记时直接跳过，保证启动幂等
  if ((await repository.readLegacyTimingMarker(client)).rows.length) return;
  const tasks = (await repository.lockTimingRows(client)).rows;
  for (const task of tasks) {
    const config: ScheduleConfig = {
      ...task.config,
      time: "05:00",
      cadence: task.config.cadence === "hourly" ? "daily" : task.config.cadence,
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
