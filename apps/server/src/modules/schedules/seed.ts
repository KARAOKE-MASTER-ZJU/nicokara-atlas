import type { Pool, PoolClient } from "pg";
import { transaction } from "../../infra/db/database.js";
import type { ScheduleConfig } from "./model.js";
import { nextScheduleTime } from "./configuration.js";
import {
  setSubscriptionTiming,
  readSubscriptionTiming,
} from "./subscriptions/settings.js";
import * as repository from "./repository.js";

export async function seedMetadataSchedules(pool: Pool) {
  return transaction(pool, async (client) => {
    await repository.lockEdits(client);
    const common = await readSubscriptionTiming(client);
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
    await migrateLegacyTiming(client, common);
  });
}

async function migrateLegacyTiming(client: PoolClient, common: ScheduleConfig) {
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
