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

/**
 * 在提交事务中串行校验所选视频，并将新增条目合并到首个活跃任务或新建一条任务
 * @param client 事务内的数据库连接
 * @param selected 去重后的视频 ID 集合
 * @param relabel 是否允许重标已有标签的视频
 * @param actor 提交任务的操作者信息
 * @returns 脱敏后的任务视图对象
 */
async function enqueueSelection(
  client: PoolClient,
  selected: Set<string>,
  relabel: boolean,
  actor: Actor | null,
) {
  // 串行化选片与合并入队，防止并发提交把同一视频重复加入不同任务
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
    // 若选中视频全部已在现有活跃任务中，直接返回该任务避免报错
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
  // 存在活跃任务时优先追加合并，保持人声检测队列单通道串行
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

/**
 * 校验请求参数并通过幂等提交包装器创建或合并人声检测任务
 * @param pool 数据库连接池
 * @param videoIds 待检测的视频 ID 数组
 * @param actor 操作者信息
 * @param options 可选配置（是否重标及幂等 requestId）
 * @returns 创建或合并后的公开任务状态对象
 */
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

/**
 * 将数据库任务行转换为前端展示视图，并估算剩余耗时
 * @param row vocal_jobs 表行数据
 * @returns 包含进度计数、当前阶段与预估剩余秒数的公开任务对象
 */
export function publicVocalJob(row: VocalJob) {
  const remaining = Math.max(0, row.items.length - row.completed);
  // 尚未完成任何条目时先按每条 90 秒给出初始预估，完成不足 3 条时标记为临时估值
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

/**
 * 查询最近的人声检测任务列表
 * @param pool 支持查询的数据库对象
 * @returns 包含公开任务视图数组的对象
 */
export async function listVocalJobs(pool: DatabaseQuery) {
  return { jobs: (await repository.listJobs(pool)).rows.map(publicVocalJob) };
}

/**
 * 取消指定活跃中的人声检测任务
 * @param pool 支持查询的数据库对象
 * @param id 待取消的任务 ID
 * @returns 取消后的公开任务对象
 */
export async function cancelVocalJob(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await repository.cancelActiveJob(pool, [id])).rows[0];
  if (!row)
    throw Object.assign(new Error("任务已结束或不存在"), { status: 404 });
  return publicVocalJob(row);
}

/**
 * 暂停或恢复指定人声检测任务
 * @param pool 支持查询的数据库对象
 * @param id 目标任务 ID
 * @param paused true 为暂停，false 为恢复排队
 * @returns 状态变更后的公开任务对象
 */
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
