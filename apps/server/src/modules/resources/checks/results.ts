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

/** 核对任务状态后，把连续完成的检查结果和进度一起保存。返回实际提交的条数，执行器据此推进游标。 */
export async function finishResourceCheckBatch(
  pool: Pool,
  job: { id: string },
  entries: CheckEntry[],
  elapsedSeconds = 0,
) {
  return transaction(pool, async (client) => {
    // 先锁检查任务，再锁曲库。暂停时可以保存此前已查完的连续结果，取消与写入不会互相错过。
    const current = (await checkRepository.lockCheck(client, [job.id])).rows[0];
    if (!current || !["running", "paused"].includes(current.status))
      return { committed: 0, status: current?.status };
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

/** 从已完成的位置起，依次核对检查结果的序号和资源标识。遇到首个不符就停止，返回本轮可以安全提交的部分。 */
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
  const successful = accepted.filter(
    (entry) => !entry.result.error && !entry.result.skip,
  );
  if (!successful.length) return counts;
  const row = await libraryRepository.requireLockedLibrary(client);
  const data = structuredClone(row.data);
  const byId = new Map(data.videos.map((video) => [video.id, video]));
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
