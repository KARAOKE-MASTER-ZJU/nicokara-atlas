import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { acceptTaskSubmission } from "@/infra/jobs/submission.js";
import type { Actor } from "@/modules/accounts/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import { readLibraryData } from "@/modules/library/repository.js";
import type { VocalJob } from "./model.js";
import * as repository from "./repository.js";
import { pendingVocalItems } from "./selection.js";

async function enqueueSelection(
  client: PoolClient,
  selected: Set<string>,
  relabel: boolean,
  actor: Actor | null,
) {
  // Serialize selection and append: two submissions may both contain the same video.
  await repository.lockSubmissions(client);
  const videos = (await readLibraryData(client))?.videos ?? [];
  const saved = new Set(videos.map((video) => video.id));
  if ([...selected].some((id) => !saved.has(id)))
    throw Object.assign(new Error("选中资源尚未保存，请先保存编辑内容"), {
      status: 400,
    });
  const active = (await repository.activeForMerge(client)).rows;
  const items = pendingVocalItems(videos, selected, active, relabel);
  if (!items.length) {
    const existing = active.find((job) =>
      job.items.some((item) => selected.has(item.videoId)),
    );
    if (existing) return publicVocalJob(existing);
    throw Object.assign(
      new Error(
        "没有符合条件的 Bilibili 资源：已跳过不可用、已在队列中或不符合标注范围的资源",
      ),
      { status: 400 },
    );
  }
  const target = active[0];
  if (target) {
    const merged = [...target.items, ...items];
    await repository.replaceItems(client, [target.id, JSON.stringify(merged)]);
    await recordActivity(client, actor, "vocal.merge", {
      jobId: target.id,
      count: items.length,
    });
    return publicVocalJob({ ...target, items: merged });
  }
  const row = (
    await repository.insertJob(client, [
      randomUUID(),
      JSON.stringify(items),
      JSON.stringify(actor),
    ])
  ).rows[0];
  await recordActivity(client, actor, "vocal.submit", {
    jobId: row.id,
    count: items.length,
  });
  return publicVocalJob(row);
}

export async function createVocalJob(
  pool: Pool,
  videoIds: unknown,
  actor: Actor | null,
  {
    relabel = false,
    requestId,
  }: { relabel?: boolean; requestId?: unknown } = {},
) {
  if (
    !Array.isArray(videoIds) ||
    !videoIds.length ||
    videoIds.some((id) => typeof id !== "string" || id.length > 200)
  )
    throw Object.assign(new Error("请选择已保存的视频资源"), { status: 400 });
  const selected = new Set<string>(videoIds);
  return acceptTaskSubmission(
    pool,
    {
      requestId,
      actor,
      kind: "vocal",
      intent: { videoIds: [...selected], relabel },
    },
    (client) => enqueueSelection(client, selected, relabel, actor),
    async (client, id) => {
      const row = (await repository.readJob(client, [id])).rows[0];
      return row && publicVocalJob(row);
    },
  );
}

export function publicVocalJob(row: VocalJob) {
  const remaining = Math.max(0, row.items.length - row.completed);
  const average = row.completed ? row.elapsed_seconds / row.completed : 90;
  return {
    id: row.id,
    status: row.status,
    total: row.items.length,
    completed: row.completed,
    labeled: row.labeled,
    review_count: row.review_count,
    failed: row.failed,
    skipped: row.skipped,
    current_title: row.current_title,
    current_phase: row.current_phase,
    current_seconds: row.current_seconds,
    current_duration: row.current_duration,
    estimated_seconds: remaining ? Math.ceil(average * remaining) : 0,
    estimate_provisional: row.completed < 3,
    updated_at: row.updated_at,
  };
}
export async function listVocalJobs(pool: DatabaseQuery) {
  return { jobs: (await repository.listJobs(pool)).rows.map(publicVocalJob) };
}
export async function cancelVocalJob(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await repository.cancelActiveJob(pool, [id])).rows[0];
  if (!row)
    throw Object.assign(new Error("任务已结束或不存在"), { status: 404 });
  return publicVocalJob(row);
}
export async function setVocalJobPaused(
  pool: DatabaseQuery,
  id: unknown,
  paused: boolean,
) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await repository.setPause(pool, paused, [id])).rows[0];
  if (!row)
    throw Object.assign(Error("任务状态已改变，请刷新后重试"), { status: 409 });
  return publicVocalJob(row);
}
