import type { Pool } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { BatchRow } from "./model.js";
import type { KtvClient } from "./client.js";
import * as repository from "./repository.js";
import { createKtvClient } from "./client.js";
import { transaction } from "@/infra/db/database.js";
import { isDeepStrictEqual } from "node:util";
import { uuidPattern } from "./model.js";
const fail = (message: string, status = 400) =>
  Object.assign(Error(message), { status });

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
export async function readKtvBatch(pool: DatabaseQuery, id: string | null) {
  if (!uuidPattern.test(id || "")) throw fail("批量点歌任务编号无效");
  const row = (await repository.readBatch(pool, [id])).rows[0];
  if (!row) throw fail("批量点歌任务不存在", 404);
  return publicKtvBatch(row);
}
/** 按传入顺序建立同一房间的点歌批次。相同批次 ID 和相同内容可重提，内容不同会返回冲突。 */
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
/** 恢复等待资源确认的批次。选择继续点歌时，当前及后续歌曲都跳过资源检查。选择跳过时，只将当前歌曲记为失败。 */
export async function resumeKtvBatch(pool: Pool, value: unknown) {
  const input = value as { id: string; skipResourceCheck: boolean };
  if (
    !uuidPattern.test(input?.id || "") ||
    typeof input.skipResourceCheck !== "boolean"
  )
    throw fail("批量点歌确认参数无效");
  return transaction(pool, async (client) => {
    const job = (await repository.lockBatch(client, [input.id])).rows[0];
    if (!job) throw fail("批量点歌任务不存在", 404);
    if (job.status !== "awaiting_confirmation") return publicKtvBatch(job);
    if (input.skipResourceCheck) {
      const items = job.items.map((item) => ({
        ...item,
        skipResourceCheck: true,
      }));
      await repository.resumeWithoutCheck(client, [
        job.id,
        JSON.stringify(items),
      ]);
    } else {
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
