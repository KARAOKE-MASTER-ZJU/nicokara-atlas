import type { Pool, PoolClient } from "pg";
import { enforceResourceStatus } from "@/modules/library/availability.js";
import { resourceCheckEligible } from "./selection.js";
import { transaction } from "@/infra/db/database.js";
import { validateLibrary } from "@/modules/library/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { CheckEntry, CheckJob, Inspection } from "./model.js";
import { applyResourceInspection } from "./inspection.js";
import * as checkRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 在短事务内校验检查任务状态，并将连续完成的检查结果与游标进度原子落库
 * @param pool 数据库连接池
 * @param job 当前检查任务标识对象
 * @param entries 从当前游标开始的连续检查结果列表
 * @param elapsedSeconds 本批次耗时（秒）
 * @returns 实际提交的分组数、最新已完成游标与任务状态
 */
export async function finishResourceCheckBatch(
  pool: Pool,
  job: { id: string },
  entries: CheckEntry[],
  elapsedSeconds = 0,
) {
  return transaction(pool, async (client) => {
    // 严格遵守“先锁检查任务行、再锁曲库行”顺序：
    // 允许 paused 状态刷盘此前已查完的连续前缀，取消（cancelled）则直接丢弃，保证取消与写入互不交错
    const current = (await checkRepository.lockCheck(client, [job.id])).rows[0];
    if (!current || !["running", "paused"].includes(current.status))
      return { committed: 0, status: current?.status };
    // 按数据库当前游标截取可安全连续提交的前缀，避免并发推进或乱序写入
    const accepted = acceptedPrefix(current, entries);
    if (!accepted.length) return { committed: 0, status: current.status };
    const counts = await persistCheckedResources(client, current, accepted);
    let failed = 0;
    let lastError: string | null = null;
    for (const entry of accepted) {
      if (entry.result.error) {
        failed += current.items[entry.index].resources.length;
        lastError = entry.result.error;
      }
    }
    await checkRepository.completeWindow(client, [
      job.id,
      accepted.length,
      counts.checked,
      counts.unavailable,
      failed,
      counts.skipped,
      lastError,
      Math.max(0, elapsedSeconds),
    ]);
    const completed = current.completed + accepted.length;
    return {
      committed: accepted.length,
      completed,
      status: completed >= current.items.length ? "completed" : current.status,
    };
  });
}

/**
 * 从数据库当前已完成游标起校验结果序号与稿件编号，截取可连续提交的安全前缀
 * @param job 已加锁的最新检查任务记录
 * @param entries 待提交的检查结果数组
 * @returns 与当前任务游标严格对齐的连续结果前缀
 */
function acceptedPrefix(job: CheckJob, entries: CheckEntry[]) {
  const accepted: CheckEntry[] = [];
  for (const entry of entries) {
    if (
      entry.index !== job.completed + accepted.length ||
      job.items[entry.index]?.key !== entry.key
    )
      break;
    accepted.push(entry);
  }
  return accepted;
}

/**
 * 将已确认的一批检查结果批量写回加锁曲库，并在有实际状态变更时保存曲库与活动日志
 * @param client 事务内的数据库连接
 * @param job 已加锁的检查任务记录
 * @param accepted 已校验可提交的连续检查结果
 * @returns 本批次有效、失效与跳过的资源条数统计
 */
async function persistCheckedResources(
  client: PoolClient,
  job: CheckJob,
  accepted: CheckEntry[],
) {
  const counts = {
    checked: 0,
    unavailable: 0,
    skipped: accepted.reduce((n, entry) => n + (entry.result.skipped || 0), 0),
  };
  // 仅包含有效上游结论的条目才需要锁曲库；全是失败或整组跳过的批次直接返回统计
  const successful = accepted.filter(
    (entry) => !entry.result.error && !entry.result.skip,
  );
  if (!successful.length) return counts;
  const row = await libraryRepository.requireLockedLibrary(client);
  const data = structuredClone(row.data);
  const byId = new Map(data.videos.map((video) => [video.id, video]));
  // 逐组应用检查结论，并基于最新曲库重新过滤检查资格，避免覆盖并发编辑后的状态
  for (const entry of successful) {
    const original = job.items[entry.index];
    const resources = original.resources.filter((target) =>
      resourceCheckEligible(byId.get(target.videoId)),
    );
    const result = applyResourceInspection(
      data,
      { ...original, resources },
      entry.result as Inspection,
      entry.checkedAt,
      { byId, enforce: false },
    );
    counts.skipped +=
      original.resources.length - resources.length + result.skipped;
    counts.checked += result.checked;
    counts.unavailable += result.unavailable;
  }
  // 整批处理完后统一刷新曲目可用状态并写库，减少重复全表状态重算
  if (counts.checked + counts.unavailable) {
    enforceResourceStatus(data);
    validateLibrary(data);
    const version = await libraryRepository.replaceLockedLibrary(
      client,
      row,
      data,
    );
    await recordActivity(client, job.actor, "resource-check.result", {
      jobId: job.id,
      key: accepted.length === 1 ? accepted[0].key : undefined,
      keys: accepted.map((entry) => entry.key),
      groups: accepted.length,
      ...counts,
      version,
    });
  }
  return counts;
}
