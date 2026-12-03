import type { Pool, PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { acceptTaskSubmission } from "@/infra/jobs/submission.js";
import { checkIdentity, resourceCheckEligible } from "./selection.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { LibraryVideo } from "@/modules/library/model.js";
import type { CheckItem, CheckJob } from "./model.js";
import * as checkRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 将数据库检查任务行转换为前端展示视图，并估算剩余耗时
 * @param row 数据库中的检查任务记录
 * @returns 面向接口返回的检查任务进度对象
 */
export function publicResourceCheck(row: CheckJob) {
  // 无历史样本时默认每组按 5 秒预估；已完成或已取消的任务剩余耗时归零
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

/**
 * 校验请求的资源 ID 列表并幂等提交资源可用性检查任务
 * @param pool 数据库连接池
 * @param videoIds 待检查的曲库视频 ID 列表
 * @param actor 提交操作的用户身份
 * @param requestId 可选的幂等请求标识
 * @returns 创建或合并后的检查任务展示对象
 */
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

/**
 * 获取最近的资源检查任务列表
 * @param pool 数据库查询对象
 * @returns 包含格式化任务列表的响应对象
 */
export async function listResourceChecks(pool: DatabaseQuery) {
  return {
    jobs: (await checkRepository.listChecks(pool)).rows.map(
      publicResourceCheck,
    ),
  };
}

/**
 * 取消指定的活跃资源检查任务
 * @param pool 数据库查询对象
 * @param id 检查任务 ID
 * @returns 已取消任务的展示对象
 */
export async function cancelResourceCheck(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(Error("任务 ID 无效"), { status: 400 });
  const row = (await checkRepository.cancelCheck(pool, [id])).rows[0];
  if (!row) throw Object.assign(Error("任务已结束或不存在"), { status: 404 });
  return publicResourceCheck(row);
}

/**
 * 暂停或恢复指定的资源检查任务
 * @param pool 数据库查询对象
 * @param id 检查任务 ID
 * @param paused 为 true 时暂停，为 false 时恢复排队
 * @returns 状态更新后的检查任务展示对象
 */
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

/**
 * 将选中且未在活跃任务中排队的 B 站资源按同一视频稿件（BV/av 号）聚合分组，避免同稿多 P 重复请求
 * @param byId 曲库视频 ID 到记录的映射
 * @param selected 去重后的选中视频 ID 列表
 * @param occupied 已存在于活跃检查任务中的视频 ID 集合
 * @returns 按稿件聚合后的检查分组列表
 */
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

/**
 * 将新增检查分组合并到现有活跃任务的未完成区间：同稿件挂入尚未检查的分组，否则追加到队尾
 * @param job 目标活跃检查任务
 * @param groups 本次待合并的新检查分组
 * @returns 合并后的完整检查分组数组
 */
function mergeCheckGroups(job: CheckJob, groups: CheckItem[]) {
  const items = structuredClone(job.items);
  for (const group of groups) {
    // 仅合并到 index >= job.completed 的未处理分组，绝不修改已完成历史位置
    const waiting = items.find(
      (item, index) => index >= job.completed && item.key === group.key,
    );
    if (waiting) waiting.resources.push(...group.resources);
    else items.push(group);
  }
  return items;
}

/**
 * 在提交事务锁保护下校验选中资源，去重分组后合并到活跃检查任务或新建检查任务
 * @param client 事务内的数据库连接
 * @param selected 去重后的选中视频 ID 列表
 * @param actor 提交操作的用户身份
 * @returns 生效检查任务的展示对象
 */
async function submitCheck(
  client: PoolClient,
  selected: string[],
  actor?: Actor | null,
) {
  // 获取检查提交事务锁，串行化活跃任务读取、去重分组与合并写回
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
  // 若无新分组产生：选中资源已在活跃任务中则直接复用该任务，否则说明没有可检查的合法 B 站资源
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
    // 已有活跃检查任务时直接追加/合并到首条任务，减少任务碎片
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
