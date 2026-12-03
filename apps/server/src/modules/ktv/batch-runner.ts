import type { Pool, PoolClient } from "pg";
import { createKtvClient } from "./client.js";
import type { KtvClient } from "./client.js";
import type { BatchRow, BatchResult, KtvFailure } from "./model.js";
import * as repository from "./repository.js";

// 批量执行器依赖的最小点歌发送接口
type SongSender = Pick<KtvClient, "add">;

/**
 * 将一批已出结果的歌曲落库并推进批次完成计数
 * @param client 持有执行器锁的数据库连接
 * @param batchId 批次 ID
 * @param results 本次产生的逐首结果列表
 */
async function checkpoint(
  client: PoolClient,
  batchId: string,
  results: BatchResult[],
) {
  if (!results.length) return;
  const succeeded = results.filter((result) => result.success).length;
  await repository.checkpoint(client, [
    batchId,
    results.length,
    succeeded,
    results.length - succeeded,
    JSON.stringify(results),
  ]);
}

/**
 * 检测到房间已更换后，将批次内所有剩余未处理的歌曲统一标记为 KTV_ROOM_CHANGED 失败
 * @param client 持有执行器锁的数据库连接
 * @param job 当前批次行
 * @param remaining 剩余未处理的曲目下标列表
 */
async function stopAfterRoomChange(
  client: PoolClient,
  job: BatchRow,
  remaining: number[],
) {
  await checkpoint(
    client,
    job.id,
    remaining.map((index) => ({
      index,
      success: false,
      songId: job.items[index].song.id,
      message: "房间已更换，停止后续点歌",
      code: "KTV_ROOM_CHANGED",
    })),
  );
}

/**
 * 发送批次中指定下标的一首歌并记录结果：回执不明时允许最多 3 次确认，资源核验失败则暂停等待用户确认
 * @param client 持有执行器锁的数据库连接
 * @param ktv 点歌发送客户端
 * @param job 当前批次行
 * @param index 待发送歌曲在 items 中的下标
 * @returns 已落库的单首执行结果；若需重试或等待人工确认则返回 undefined
 */
async function sendBatchEntry(
  client: PoolClient,
  ktv: SongSender,
  job: BatchRow,
  index: number,
) {
  const item = job.items[index];
  // 兼容旧版批次将当前未完成条目的尝试次数存在顶层 attempts 字段上的结构
  const previous =
    job.item_attempts[index] ?? (index === job.completed ? job.attempts : 0);
  const attempt = previous + 1;
  // 发单前先持久化尝试次数，确保进程中途崩溃重启后仍能准确计数
  await repository.markRunning(client, [
    job.id,
    JSON.stringify({ ...job.item_attempts, [index]: attempt }),
  ]);

  let result: BatchResult;
  try {
    const added = await ktv.add(item);
    if (!added?.success)
      throw Object.assign(Error("点歌未成功"), { status: 502 });
    result = { index, success: true, songId: item.song.id };
  } catch (cause) {
    const error = cause as KtvFailure;
    // 回执不明（KTV_UNCERTAIN）且未达 3 次上限时暂不落失败，留待下一轮通过查房重试确认
    if (error.code === "KTV_UNCERTAIN" && attempt < 3) return;
    // B 站资源校验失败或暂时无法确认时暂停批次，等待前端用户决定跳过或忽略校验继续
    if (
      error.code === "KTV_RESOURCE_UNVERIFIED" ||
      error.code === "KTV_RESOURCE_INVALID"
    ) {
      const confirmation = {
        index,
        code: error.code,
        message: String(error.message || "资源检查失败").slice(0, 300),
      };
      await repository.askForConfirmation(client, [
        job.id,
        JSON.stringify(confirmation),
      ]);
      return;
    }
    result = {
      index,
      success: false,
      songId: item.song.id,
      message: String(error.message || "点歌失败").slice(0, 300),
      code: error.code || null,
    };
  }
  await checkpoint(client, job.id, [result]);
  return result;
}

/**
 * 取出最早的待处理批次并按原顺序推进下一首歌曲；若房间已更换则中止该批次剩余曲目
 * @param client 持有会话级执行器锁的数据库连接
 * @param ktv 点歌发送客户端
 */
async function advanceNextBatch(client: PoolClient, ktv: SongSender) {
  const job = (await repository.readNextBatch(client)).rows[0];
  if (!job) return;
  if (job.completed >= job.items.length) {
    await repository.completeBatch(client, [job.id]);
    return;
  }
  const finished = new Set(job.results.map((result) => result.index));
  const remaining = job.items
    .map((_, index) => index)
    .filter((index) => !finished.has(index));
  // 若上一轮已落盘 KTV_ROOM_CHANGED 但进程在收尾剩余条目之前退出，此处补做批量中止
  if (job.results.some((result) => result.code === "KTV_ROOM_CHANGED")) {
    await stopAfterRoomChange(client, job, remaining);
    return;
  }
  // 会话级咨询锁覆盖整个发单与落库周期，确保同一时刻只有一首在发送且严格保序
  const [next, ...later] = remaining;
  if (next === undefined) return;
  const result = await sendBatchEntry(client, ktv, job, next);
  if (result?.code === "KTV_ROOM_CHANGED")
    await stopAfterRoomChange(client, job, later);
}

/**
 * 尝试获取全局执行器会话锁并推进一首批量点歌任务，未抢到锁时直接返回
 * @param pool 数据库连接池
 * @param options 可选配置，支持注入自定义 ktv 发送客户端
 */
export async function runKtvBatchStep(
  pool: Pool,
  { ktv = createKtvClient() }: { ktv?: SongSender } = {},
) {
  const client = await pool.connect();
  try {
    // 抢占会话级咨询锁 742918，避免多实例并发争抢同一批次
    if (!(await repository.tryRunnerLock(client)).rows[0]?.locked) return;
    try {
      await advanceNextBatch(client, ktv);
    } finally {
      await repository.releaseRunnerLock(client);
    }
  } finally {
    client.release();
  }
}

/**
 * 启动定时轮询推进批量点歌任务的后台执行器
 * @param pool 数据库连接池
 * @param options 可选配置：自定义 ktv 客户端与轮询最小间隔 intervalMs
 * @returns 定时器句柄（已 unref，不阻塞进程退出）
 */
export function startKtvBatchRunner(
  pool: Pool,
  {
    ktv = createKtvClient(),
    intervalMs = 1000,
  }: { ktv?: SongSender; intervalMs?: number } = {},
) {
  let busy = false;
  let lastFinished = 0;
  async function tick() {
    // 单进程内防重入，并保证两次发单之间至少间隔 intervalMs
    if (busy || Date.now() - lastFinished < intervalMs) return;
    busy = true;
    try {
      await runKtvBatchStep(pool, { ktv });
    } catch (error) {
      console.error("KTV batch:", (error as Error).message);
    } finally {
      lastFinished = Date.now();
      busy = false;
    }
  }
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return timer;
}
