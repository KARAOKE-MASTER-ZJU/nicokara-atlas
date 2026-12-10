import type { Actor } from "@/modules/accounts/model.js";
import { actorKey, canCurate, canManage, fail } from "./model.js";

/**
 * 按账号限制改动条数（docs/redesign.md §7）：普通账号与受信任账号每小时最多改这么多条
 *（编辑、审核、处理报错都算；收录资源不算，给收录的资源挂歌算），超出返回 429。
 * 管理员、API Key、后台任务不限。
 * 只计数在内存里，服务重启后清零；限流的作用是让捣乱的人一次改不了太多
 */
export const editQuota = { perHour: 200, trustedPerHour: 1000 };

const HOUR = 3_600_000;
// 账号 → 这一小时内每次改动的 [时间, 条数]
const usage = new Map<string, [number, number][]>();
// 账号 → 最近一次被限流的时间，状态页标出来
const throttled = new Map<string, number>();

/**
 * 记下这次要改的条数；加上之前一小时的超过上限就拒绝（这次一条都不改）
 * @param actor 当前账号
 * @param count 这次改动的条数
 */
export function useQuota(actor: Actor, count: number) {
  if (actor.kind !== "user" || canManage(actor)) return;
  const key = actorKey(actor),
    now = Date.now();
  const recent = (usage.get(key) ?? []).filter(([at]) => at > now - HOUR);
  const used = recent.reduce((sum, [, n]) => sum + n, 0);
  const limit = canCurate(actor) ? editQuota.trustedPerHour : editQuota.perHour;
  if (used + count > limit) {
    usage.set(key, recent);
    throttled.set(key, now);
    throw fail(
      429,
      `修改太频繁：每小时最多 ${limit} 条，请稍后再试`,
      "EDIT_QUOTA",
    );
  }
  recent.push([now, count]);
  usage.set(key, recent);
}

/** 近 24 小时被限流过的账号（操作日志里的操作者，如 user:<id>）与最近一次的时间 */
export function recentlyThrottled() {
  const since = Date.now() - 24 * HOUR;
  return new Map([...throttled].filter(([, at]) => at > since));
}

/** 测试用：清空计数 */
export function forgetQuota() {
  usage.clear();
  throttled.clear();
}
