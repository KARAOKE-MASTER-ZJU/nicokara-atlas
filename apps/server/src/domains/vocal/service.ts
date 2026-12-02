import type { Pool } from "pg";
import type { Actor } from "../accounts/model.js";
import type { DatabaseQuery } from "../../db/database.js";
import type { VocalItem, VocalJob, VocalResult } from "./model.js";
import {
  applyVocalResult,
  canonicalVocalUrl,
  classifyVocal,
  vocalEligible,
} from "./classification.js";
import * as repository from "./repository.js";
import * as libraryRepository from "../library/task-repository.js";
import { acceptTaskSubmission } from "../tasks/submission.js";
import { saveHistorySnapshot } from "../library/history.js";
import { resourceUnavailable } from "../resources/resource-status.js";
import { randomUUID } from "node:crypto";
import { transaction } from "../../db/database.js";
import { validateLibrary } from "../library/model.js";
import { recordActivity } from "../accounts/repository.js";

export { vocalJobSchema } from "./repository.js";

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
  return acceptTaskSubmission(
    pool,
    {
      requestId,
      actor,
      kind: "vocal",
      intent: { videoIds: [...new Set<string>(videoIds)], relabel },
    },
    async (client) => {
      await repository.lockSubmissions(client);
      const data = (await libraryRepository.readTaskLibrary(client)).rows[0]
        ?.data;
      const selected = new Set<string>(videoIds);
      const savedIds = new Set(data?.videos.map((v) => v.id));
      if ([...selected].some((id) => !savedIds.has(id)))
        throw Object.assign(new Error("选中资源尚未保存，请先保存编辑内容"), {
          status: 400,
        });
      const active = (await repository.activeForMerge(client)).rows;
      const occupied = new Set(
        active.flatMap((j) =>
          j.items.slice(j.completed || 0).map((i) => i.videoId),
        ),
      );
      const items = data!.videos
        .filter(
          (v) =>
            selected.has(v.id) &&
            !occupied.has(v.id) &&
            (relabel ? !resourceUnavailable(v) : vocalEligible(v)) &&
            canonicalVocalUrl(v.url),
        )
        .map((v) => ({
          videoId: v.id,
          title: v.title,
          url: v.url,
          ...(relabel
            ? { relabel: true, expectedTags: [...(v.tagIds || [])].sort() }
            : {}),
        }));
      if (!items.length) {
        const existing = active.find((j) =>
          j.items.some((i) => selected.has(i.videoId)),
        );
        if (existing) return publicVocalJob(existing);
        throw Object.assign(
          new Error(
            "没有符合条件的 Bilibili 资源：已跳过不可用、已在队列中或不符合标注范围的资源",
          ),
          { status: 400 },
        );
      }
      if (active.length) {
        const target = active[0],
          merged = [...target.items, ...items];
        await repository.replaceItems(client, [
          target.id,
          JSON.stringify(merged),
        ]);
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
    },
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
export async function finishVocalItem(
  pool: Pool,
  job: Pick<VocalJob, "id">,
  item: VocalItem,
  result: VocalResult,
  elapsedSeconds: number,
) {
  return transaction(pool, async (client) => {
    const current = (await repository.lockJob(client, [job.id])).rows[0];
    if (
      current?.status !== "running" ||
      current.items[current.completed]?.videoId !== item.videoId
    )
      return;
    const row = (await libraryRepository.lockTaskLibrary(client)).rows[0];
    const data = structuredClone(row.data);
    const outcome = result.error
      ? "failed"
      : applyVocalResult(data, item, result).outcome;
    if (["labeled", "review"].includes(outcome)) {
      validateLibrary(data);
      const version = randomUUID();
      await saveHistorySnapshot(client, row.version, row.data, {
        background: true,
      });
      await libraryRepository.writeTaskLibrary(client, [data, version]);
      await recordActivity(client, current.actor, "vocal.label", {
        jobId: job.id,
        videoId: item.videoId,
        label: classifyVocal(result.mean, result.coverage),
        mean: result.mean,
        coverage: result.coverage,
        version,
      });
    }
    await repository.finishItem(client, [
      job.id,
      Number(outcome === "labeled"),
      Number(outcome === "review"),
      Number(outcome === "failed"),
      Number(outcome === "skipped"),
      elapsedSeconds,
      JSON.stringify([
        {
          videoId: item.videoId,
          outcome,
          mean: result.mean,
          coverage: result.coverage,
          error: result.error || null,
        },
      ]),
    ]);
  });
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
