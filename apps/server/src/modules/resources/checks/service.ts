import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "../../../infra/db/database.js";
import type { Actor } from "../../../domains/accounts/model.js";
import { acceptTaskSubmission } from "../../../infra/jobs/submission.js";
import { checkIdentity, resourceCheckEligible } from "./selection.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "../../../domains/accounts/repository.js";
import type { LibraryVideo } from "../../library/model.js";
import type { CheckItem, CheckJob } from "./model.js";
import * as checkRepository from "./repository.js";
import * as libraryRepository from "../../library/repository.js";

export function publicResourceCheck(row: CheckJob) {
  const remaining = Math.max(0, row.items.length - row.completed);
  const average =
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
  const selected = [...new Set<string>(videoIds)];
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "check", intent: selected },
    (client) => submitCheck(client, selected, actor),
    async (client, id) => {
      const row = (await checkRepository.readCheck(client, [id])).rows[0];
      return row && publicResourceCheck(row);
    },
  );
}

export async function listResourceChecks(pool: DatabaseQuery) {
  return {
    jobs: (await checkRepository.listChecks(pool)).rows.map(
      publicResourceCheck,
    ),
  };
}

export async function cancelResourceCheck(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await checkRepository.cancelCheck(pool, [id])).rows[0];
  if (!row) throw Object.assign(Error("任务已结束或不存在"), { status: 404 });
  return publicResourceCheck(row);
}

export async function setResourceCheckPaused(
  pool: DatabaseQuery,
  id: unknown,
  paused: boolean,
) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await checkRepository.setPause(pool, paused, [id])).rows[0];
  if (!row)
    throw Object.assign(Error("任务状态已改变，请刷新后重试"), { status: 409 });
  return publicResourceCheck(row);
}

function prepareCheckGroups(
  byId: Map<string, LibraryVideo>,
  selected: string[],
  occupied: Set<string>,
) {
  const groups = new Map<string, CheckItem>();
  for (const id of selected) {
    if (occupied.has(id)) continue;
    const video = byId.get(id);
    if (!resourceCheckEligible(video)) continue;
    const identity = checkIdentity(video.url);
    if (!identity) continue;
    const group = groups.get(identity.key) ?? {
      key: identity.key,
      title: video.title,
      resources: [],
    };
    group.resources.push({ videoId: id, url: video.url, page: identity.page });
    groups.set(identity.key, group);
  }
  return [...groups.values()];
}

function mergeCheckGroups(job: CheckJob, groups: CheckItem[]) {
  const items = structuredClone(job.items);
  for (const group of groups) {
    const waiting = items.find(
      (item, index) => index >= job.completed && item.key === group.key,
    );
    if (waiting) waiting.resources.push(...group.resources);
    else items.push(group);
  }
  return items;
}

async function submitCheck(
  client: PoolClient,
  selected: string[],
  actor?: Actor | null,
) {
  await checkRepository.lockSubmissions(client);
  const data = await libraryRepository.readLibraryData(client);
  const byId = new Map(data?.videos.map((video) => [video.id, video]));
  if (selected.some((id) => !byId.has(id)))
    throw Object.assign(Error("选中资源尚未保存，请先保存编辑内容"), {
      status: 400,
    });
  const active = (await checkRepository.activeForMerge(client)).rows;
  const occupied = new Set(
    active.flatMap((job) =>
      job.items.flatMap((item) =>
        item.resources.map((target) => target.videoId),
      ),
    ),
  );
  const groups = prepareCheckGroups(byId, selected, occupied);
  if (!groups.length) {
    const existing = active.find((job) =>
      job.items.some((item) =>
        item.resources.some((target) => selected.includes(target.videoId)),
      ),
    );
    if (existing) return publicResourceCheck(existing);
    throw Object.assign(Error("没有可检查的 Bilibili 资源"), { status: 400 });
  }
  if (active.length) {
    const target = active[0];
    const items = mergeCheckGroups(target, groups);
    await checkRepository.replaceItems(client, [
      target.id,
      JSON.stringify(items),
    ]);
    await recordActivity(client, actor, "resource-check.merge", {
      jobId: target.id,
      added: selected.filter((id) => !occupied.has(id)).length,
    });
    return publicResourceCheck({ ...target, items });
  }
  const job = (
    await checkRepository.insertCheck(client, [
      randomUUID(),
      JSON.stringify(groups),
      JSON.stringify(actor),
    ])
  ).rows[0];
  await recordActivity(client, actor, "resource-check.submit", {
    jobId: job.id,
    groups: groups.length,
  });
  return publicResourceCheck(job);
}
