import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { BatchRow } from "./model.js";
import type { KtvClient } from "./client.js";
import * as repository from "./repository.js";
import { createKtvClient } from "./client.js";
import { transaction } from "@/infra/db/database.js";
import { isDeepStrictEqual } from "node:util";
import { uuidPattern } from "./model.js";

// 构造带 HTTP 状态码的批量点歌业务错误
const fail = (message: string, status = 400) =>
  Object.assign(Error(message), { status });

/**
 * 将数据库批次行格式化为对外返回的公开进度结构，结果按原始曲目顺序排序
 * @param row 数据库批次行
 * @returns 对外暴露的批次状态与逐首结果对象
 */
export function publicKtvBatch(row: BatchRow) {
  return {
    id: row.id,
    status: row.status,
    total: row.items.length,
    completed: row.completed,
    succeeded: row.succeeded,
    failed: row.failed,
    results: [...row.results].sort((a, b) => a.index - b.index),
    ...(row.resource_error ? { resourceError: row.resource_error } : {}),
  };
}

/**
 * 按批次 ID 查询批量点歌任务的当前进度
 * @param pool 数据库查询对象
 * @param id 批次 UUID
 * @returns 公开格式的批次进度对象，不存在时抛出 404
 */
export async function readKtvBatch(pool: DatabaseQuery, id: string | null) {
  if (!uuidPattern.test(id || "")) throw fail("批量点歌任务编号无效");
  const row = (await repository.readBatch(pool, [id])).rows[0];
  if (!row) throw fail("批量点歌任务不存在", 404);
  return publicKtvBatch(row);
}

/**
 * 创建同一房间的批量点歌任务：支持同 ID 同内容幂等重试，同 ID 不同内容返回 409，活跃队列满 100 返回 429
 * @param pool 数据库连接池
 * @param value 包含批次 id 与歌曲列表 items 的原始请求体
 * @param ktv 提供 prepare 校验方法的 KTV 客户端
 * @returns 新建或幂等命中的公开批次对象
 */
export async function createKtvBatch(
  pool: Pool,
  value: unknown,
  ktv: Pick<KtvClient, "prepare"> = createKtvClient(),
) {
  const input = value as { id: string; items: unknown[] };
  if (
    !input ||
    !uuidPattern.test(input.id || "") ||
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 1000
  )
    throw fail("请选择 1 到 1000 首歌曲");
  // 校验并规整批次内每一首歌曲，确保全部指向同一房间且不含重复条目 ID 或 requestId
  const items = input.items.map((item) => {
    const prepared = ktv.prepare(item);
    return {
      roomId: prepared.roomId,
      uuid: prepared.uuid,
      requestId: prepared.requestId,
      ...(prepared.allowUnverified === true ? { allowUnverified: true } : {}),
      ...(prepared.skipResourceCheck === true
        ? { skipResourceCheck: true }
        : {}),
      song: prepared.song,
    };
  });
  if (
    items.some(
      (item) => item.roomId !== items[0].roomId || item.uuid !== items[0].uuid,
    ) ||
    new Set(items.map((item) => item.song.id)).size !== items.length ||
    new Set(items.map((item) => item.requestId)).size !== items.length
  )
    throw fail("歌曲必须属于同一房间，且不能包含重复请求");
  return transaction(pool, async (client) => {
    // 加事务咨询锁串行化同 ID 幂等判断与活跃任务计数，避免并发突破 100 批上限
    await repository.lockSubmissions(client);
    const previous = (await repository.readBatch(client, [input.id])).rows[0];
    if (previous) {
      if (!isDeepStrictEqual(previous.items, items))
        throw fail("同一任务编号不能提交不同歌曲", 409);
      return publicKtvBatch(previous);
    }
    const count = (await repository.activeCount(client)).rows[0].n;
    if (count >= 100) throw fail("点歌队列繁忙，请稍后重试", 429);
    return publicKtvBatch(
      (await repository.insertBatch(client, [input.id, JSON.stringify(items)]))
        .rows[0],
    );
  });
}

/**
 * 恢复因资源校验失败暂停的批次：skipResourceCheck 为 true 时整批跳过校验继续，为 false 时跳过当前曲目记为失败
 * @param pool 数据库连接池
 * @param value 包含批次 id 与 skipResourceCheck 决策的请求体
 * @returns 更新后的公开批次进度对象
 */
export async function resumeKtvBatch(pool: Pool, value: unknown) {
  const input = value as { id: string; skipResourceCheck: boolean };
  if (
    !uuidPattern.test(input?.id || "") ||
    typeof input.skipResourceCheck !== "boolean"
  )
    throw fail("批量点歌确认参数无效");
  return transaction(pool, async (client) => {
    // 锁住批次行，非等待确认状态直接幂等返回当前快照
    const job = (await repository.lockBatch(client, [input.id])).rows[0];
    if (!job) throw fail("批量点歌任务不存在", 404);
    if (job.status !== "awaiting_confirmation") return publicKtvBatch(job);
    if (input.skipResourceCheck) {
      // 用户选择继续点歌：为当前及后续全部曲目开启 skipResourceCheck 后重新入队
      const items = job.items.map((item) => ({
        ...item,
        skipResourceCheck: true,
      }));
      await repository.resumeWithoutCheck(client, [
        job.id,
        JSON.stringify(items),
      ]);
    } else {
      // 用户选择跳过：仅把当前报错曲目落为失败，继续推进剩余歌曲
      const result = {
        ...job.resource_error,
        success: false,
        songId: job.items[job.resource_error!.index].song.id,
      };
      await repository.skipRejectedSong(client, [
        job.id,
        JSON.stringify([result]),
      ]);
    }
    return publicKtvBatch(
      (await repository.readBatch(client, [job.id])).rows[0],
    );
  });
}
