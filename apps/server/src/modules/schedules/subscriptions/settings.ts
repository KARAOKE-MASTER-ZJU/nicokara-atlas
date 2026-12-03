import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { transaction } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import {
  invalid,
  nextScheduleTime,
  validateTiming,
} from "@/modules/schedules/configuration.js";
import type { ScheduleConfig } from "@/modules/schedules/model.js";
import * as repository from "./repository.js";
import { lockEdits } from "@/modules/schedules/repository.js";

export async function readSubscriptionTiming(
  db: DatabaseQuery,
): Promise<ScheduleConfig> {
  const {
    rows: [setting],
  } = await repository.readTiming(db);
  return setting?.value || { cadence: "daily", time: "05:00", weekday: 1 };
}

export async function setSubscriptionTiming(
  client: PoolClient,
  config: ScheduleConfig,
) {
  const serialized = JSON.stringify(config);
  await repository.writeSubscriptionTiming(client, [serialized]);
  await repository.syncSubscriptionTiming(client, [
    serialized,
    nextScheduleTime(config),
  ]);
}

export function changeSubscriptionTiming(
  pool: Pool,
  input: Partial<ScheduleConfig>,
  actor: Actor,
) {
  const config = validateTiming(input);
  return transaction(pool, async (client) => {
    await lockEdits(client);
    await setSubscriptionTiming(client, config);
    await recordActivity(client, actor, "schedule.subscription-timing", {
      config,
    });
    return { success: true, config };
  });
}

export async function controlSubscriptions(
  pool: Pool,
  action: string,
  actor: Actor,
) {
  if (action !== "enable" && action !== "disable" && action !== "run")
    throw invalid("收藏集统一操作无效");
  return transaction(pool, async (client) => {
    await lockEdits(client);
    const timing = await readSubscriptionTiming(client);
    let affected;
    if (action === "run") {
      affected = await repository.requestAllSubscriptions(client, [
        JSON.stringify(actor),
      ]);
    } else {
      const enabled = action === "enable";
      affected = await repository.setAllSubscriptions(
        client,
        enabled,
        nextScheduleTime(timing),
        JSON.stringify(actor),
      );
      await repository.writeSubscriptionsEnabled(client, [
        JSON.stringify(enabled),
      ]);
    }
    const count = affected.rows.length;
    await recordActivity(client, actor, "schedule.subscriptions." + action, {
      count,
    });
    return { success: true, count };
  });
}
