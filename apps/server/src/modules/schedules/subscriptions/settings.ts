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

/**
 * 读取订阅调度配置
 * @param db 数据库连接池，要求有查询接口
 * @returns 订阅共享的定时调度配置；未配置时返回默认值（每天 05:00）
 */
export async function readSubscriptionTiming(
  db: DatabaseQuery,
): Promise<ScheduleConfig> {
  const {
    rows: [setting],
  } = await repository.readTiming(db);
  return setting?.value || { cadence: "daily", time: "05:00", weekday: 1 };
}

/**
 * 保存全局订阅调度配置，并将变更同步到所有订阅任务
 * @param client 数据库连接池
 * @param config 定时调度配置
 */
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

/**
 * 修改订阅调度配置
 * @param pool 数据库连接池
 * @param input 新的定时调度配置（可选部分）
 * @param actor 操作者
 * @returns 更新结果与生效后的定时调度配置
 */
export function changeSubscriptionTiming(
  pool: Pool,
  input: Partial<ScheduleConfig>,
  actor: Actor,
) {
  const config = validateTiming(input);
  return transaction(pool, async (client) => {
    // 串行化调度配置编辑，防止与其他任务修改并发冲突
    await lockEdits(client);
    await setSubscriptionTiming(client, config);
    await recordActivity(client, actor, "schedule.subscription-timing", {
      config,
    });
    return { success: true, config };
  });
}

/**
 * 控制订阅任务的启用、禁用或立即执行
 * @param pool 数据库连接池
 * @param action 行为
 * @param actor 操作者
 * @returns 操作结果及受影响的订阅任务数量
 */
export async function controlSubscriptions(
  pool: Pool,
  action: string,
  actor: Actor,
) {
  if (action !== "enable" && action !== "disable" && action !== "run")
    throw invalid("收藏集统一操作无效");
  return transaction(pool, async (client) => {
    // 串行化批量控制操作，避免与新建订阅或修改时间竞态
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
      // 同步记录全局开关，供后续新建订阅继承默认启用状态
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
