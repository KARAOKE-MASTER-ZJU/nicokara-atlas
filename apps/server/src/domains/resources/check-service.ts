import type { Pool } from "pg";
import { applyResourceInspection, checkIdentity } from "./inspection.js";
import type { Actor } from "../accounts/model.js";
import type { DatabaseQuery } from "../../db/database.js";
import type {
  CheckEntry,
  CheckItem,
  CheckJob,
  CheckResult,
  Inspection,
} from "./model.js";
import * as repository from "./check-repository.js";
import * as libraryRepository from "../library/task-repository.js";
import { acceptTaskSubmission } from "../tasks/submission.js";
import { historyPolicy } from "../library/history.js";
import {
  enforceResourceStatus,
  resourceCheckEligible,
} from "./resource-status.js";
import { randomUUID } from "node:crypto";
import { transaction } from "../../db/database.js";
import { validateLibrary } from "../library/model.js";
import { recordActivity } from "../accounts/repository.js";

export { resourceCheckSchema } from "./check-repository.js";

export function publicResourceCheck(row: CheckJob) {
  const remaining = Math.max(0, row.items.length - row.completed),
    average =
      row.completed && row.elapsed_seconds > 0
        ? row.elapsed_seconds / row.completed
        : 5;
  return {
    id: row.id,
    status: row.status,
    total: row.items.reduce((n, i) => n + i.resources.length, 0),
    groups: row.items.length,
    completedGroups: row.completed,
    estimated_seconds: ["completed", "cancelled"].includes(row.status)
      ? 0
      : Math.ceil(remaining * Math.max(0.1, average)),
    estimate_provisional: !(row.completed && row.elapsed_seconds > 0),
    checked: row.checked,
    unavailable: row.unavailable,
    failed: row.failed,
    skipped: row.skipped,
    current_title: row.current_title,
    last_error: row.last_error,
  };
}
export async function createResourceCheck(
  pool: Pool,
  videoIds: unknown,
  actor?: Actor | null,
  requestId?: unknown,
) {
  if (
    !Array.isArray(videoIds) ||
    !videoIds.length ||
    videoIds.length > 20000 ||
    videoIds.some((id) => typeof id !== "string" || !id || id.length > 200)
  )
    throw Object.assign(Error("请选择资源"), { status: 400 });
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "check", intent: [...new Set(videoIds)] },
    async (client) => {
      await repository.lockSubmissions(client);
      const data = (await libraryRepository.readTaskLibrary(client)).rows[0]
        ?.data;
      const byId = new Map((data?.videos || []).map((v) => [v.id, v])),
        selected = [...new Set<string>(videoIds)];
      if (selected.some((id) => !byId.has(id)))
        throw Object.assign(Error("选中资源尚未保存，请先保存编辑内容"), {
          status: 400,
        });
      const active = (await repository.activeForMerge(client)).rows;
      const occupied = new Set(
        active.flatMap((j) =>
          j.items.flatMap((i) => i.resources.map((r) => r.videoId)),
        ),
      );
      const groups = new Map<string, CheckItem>();
      for (const id of selected) {
        if (occupied.has(id)) continue;
        const video = byId.get(id);
        if (!resourceCheckEligible(video)) continue;
        const identity = checkIdentity(video.url);
        if (!identity) continue;
        const item = groups.get(identity.key) || {
          key: identity.key,
          title: video.title,
          resources: [],
        };
        item.resources.push({
          videoId: id,
          url: video.url,
          page: identity.page,
        });
        groups.set(identity.key, item);
      }
      if (!groups.size) {
        const existing = active.find((j) =>
          j.items.some((i) =>
            i.resources.some((r) => selected.includes(r.videoId)),
          ),
        );
        if (existing) return publicResourceCheck(existing);
        throw Object.assign(Error("没有可检查的 Bilibili 资源"), {
          status: 400,
        });
      }
      if (active.length) {
        const target = active[0],
          items = structuredClone(target.items);
        for (const group of groups.values()) {
          const existing = items.find(
            (item, index) =>
              index >= target.completed && item.key === group.key,
          );
          if (existing) existing.resources.push(...group.resources);
          else items.push(group);
        }
        await repository.replaceItems(client, [
          target.id,
          JSON.stringify(items),
        ]);
        await recordActivity(client, actor, "resource-check.merge", {
          jobId: target.id,
          added: selected.filter((id) => !occupied.has(id)).length,
        });
        return publicResourceCheck({ ...target, items });
      }
      const row = (
        await repository.insertCheck(client, [
          randomUUID(),
          JSON.stringify([...groups.values()]),
          JSON.stringify(actor),
        ])
      ).rows[0];
      await recordActivity(client, actor, "resource-check.submit", {
        jobId: row.id,
        groups: groups.size,
      });
      return publicResourceCheck(row);
    },
    async (client, id) => {
      const row = (await repository.readCheck(client, [id])).rows[0];
      return row && publicResourceCheck(row);
    },
  );
}
export async function listResourceChecks(pool: DatabaseQuery) {
  return {
    jobs: (await repository.listChecks(pool)).rows.map(publicResourceCheck),
  };
}
export async function cancelResourceCheck(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await repository.cancelCheck(pool, [id])).rows[0];
  if (!row) throw Object.assign(Error("任务已结束或不存在"), { status: 404 });
  return publicResourceCheck(row);
}
export async function finishResourceCheck(
  pool: Pool,
  job: { id: string; completed?: number },
  item: CheckItem,
  result: CheckResult,
) {
  return finishResourceCheckBatch(
    pool,
    job,
    [{ index: job.completed ?? 0, key: item.key, result }],
    Math.max(0, Number(result.elapsedSeconds) || 0),
  );
}
export async function finishResourceCheckBatch(
  pool: Pool,
  job: { id: string },
  entries: CheckEntry[],
  elapsedSeconds = 0,
) {
  return transaction(pool, async (client) => {
    const current = (await repository.lockCheck(client, [job.id])).rows[0];
    if (!current || !["running", "paused"].includes(current.status))
      return { committed: 0, status: current?.status };
    const accepted: CheckEntry[] = [];
    for (const entry of entries) {
      if (
        entry.index !== current.completed + accepted.length ||
        current.items[entry.index]?.key !== entry.key
      )
        break;
      accepted.push(entry);
    }
    if (!accepted.length) return { committed: 0, status: current.status };
    const counts = { checked: 0, unavailable: 0, skipped: 0 };
    let failed = 0,
      lastError: string | null = null,
      version;
    for (const entry of accepted) counts.skipped += entry.result.skipped || 0;
    const successful = accepted.filter(
      (entry) => !entry.result.error && !entry.result.skip,
    );
    if (successful.length) {
      const row = (await libraryRepository.lockTaskLibrary(client)).rows[0];
      const data = structuredClone(row.data),
        byId = new Map(data.videos.map((v) => [v.id, v]));
      for (const entry of successful) {
        const item = {
          ...current.items[entry.index],
          resources: current.items[entry.index].resources.filter((target) =>
            resourceCheckEligible(byId.get(target.videoId)),
          ),
        };
        counts.skipped +=
          current.items[entry.index].resources.length - item.resources.length;
        const added = applyResourceInspection(
          data,
          item,
          entry.result as Inspection,
          entry.checkedAt,
          { byId, enforce: false },
        );
        for (const name of Object.keys(counts) as (keyof typeof counts)[])
          counts[name] += added[name];
      }
      if (counts.checked + counts.unavailable) {
        enforceResourceStatus(data);
        validateLibrary(data);
        version = randomUUID();
        // Copy the already locked library inside PostgreSQL, rather than sending
        // its 12+ MiB JSON back again for the throttled history check.
        await libraryRepository.copyBackgroundSnapshot(client, [
          row.version,
          historyPolicy.backgroundIntervalSeconds,
        ]);
        await libraryRepository.writeTaskLibrary(client, [data, version]);
        await recordActivity(client, current.actor, "resource-check.result", {
          jobId: job.id,
          key: accepted.length === 1 ? accepted[0].key : undefined,
          keys: accepted.map((entry) => entry.key),
          groups: accepted.length,
          ...counts,
          version,
        });
      }
    }
    for (const entry of accepted)
      if (entry.result.error) {
        failed += current.items[entry.index].resources.length;
        lastError = entry.result.error;
      }
    await repository.completeWindow(client, [
      job.id,
      accepted.length,
      counts.checked,
      counts.unavailable,
      failed,
      counts.skipped,
      lastError,
      Math.max(0, elapsedSeconds),
    ]);
    return {
      committed: accepted.length,
      completed: current.completed + accepted.length,
      status:
        current.completed + accepted.length >= current.items.length
          ? "completed"
          : current.status,
    };
  });
}
export async function setResourceCheckPaused(
  pool: DatabaseQuery,
  id: unknown,
  paused: boolean,
) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await repository.setPause(pool, paused, [id])).rows[0];
  if (!row)
    throw Object.assign(Error("任务状态已改变，请刷新后重试"), { status: 409 });
  return publicResourceCheck(row);
}
