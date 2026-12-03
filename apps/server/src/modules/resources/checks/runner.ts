import type { Pool, PoolClient } from "pg";
import type { SearchAdmission } from "@atlas/bilibili";
import { readIneligibleVideoIds } from "./selection.js";
import { bilibili } from "@/infra/bilibili/runtime.js";
import type { CheckEntry, CheckItem, CheckJob, Inspection } from "./model.js";
import { inspectVideo } from "./lookup.js";
import { finishResourceCheckBatch } from "./results.js";
import * as checkRepository from "./repository.js";

// 资源检查窗口的并发、批大小、刷盘周期与中止控制配置
interface CheckWindowOptions {
  inspect?: typeof inspectVideo;
  policy?: SearchAdmission;
  concurrency?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  controlIntervalMs?: number;
  signal?: AbortSignal;
}

// 用于控制循环等待的短休眠函数
const scanSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 从已完成游标起截取一个窗口并发检查，按序刷盘连续完成的结果并响应暂停或取消
 * @param pool 数据库连接池
 * @param job 当前检查任务快照
 * @param options 窗口并发数、批大小、刷盘间隔、状态轮询间隔及外部中止信号
 * @returns 窗口结束时的游标位置及是否因暂停/取消而提前停止
 */
export async function runResourceCheckWindow(
  pool: Pool,
  job: CheckJob,
  {
    inspect = inspectVideo,
    policy = bilibili.policy,
    concurrency = 1,
    batchSize = 20,
    flushIntervalMs = 10000,
    controlIntervalMs = 250,
    signal,
  }: CheckWindowOptions = {},
) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const workers = concurrency === 2 ? 2 : 1;
  const size = Math.min(20, Math.max(1, Math.trunc(batchSize) || 20));
  const flushMs = Math.max(1, Number(flushIntervalMs) || 10000);
  // 窗口开始前先查出无需检查的失效视频集合，免去无意义的上游请求
  const ineligible = await readIneligibleVideoIds(pool);
  const end = Math.min(job.items.length, job.completed + size);
  const ready = new Map<number, CheckEntry>();
  let next = job.completed;
  let cursor = job.completed;
  let lastFlush = Date.now();
  let done = false;
  let stopped = false;
  // 工作协程循环领取窗口内下一组稿件并写入乱序就绪表 ready
  async function inspectNext() {
    while (next < end && !controller.signal.aborted) {
      const index = next++;
      const entry = await inspectEntry(
        index,
        job.items[index],
        ineligible,
        inspect,
        policy,
        workers,
        controller.signal,
      );
      if (!controller.signal.aborted) ready.set(index, entry);
    }
  }
  const work = Promise.all(
    Array.from({ length: workers }, inspectNext),
  ).finally(() => {
    done = true;
  });
  try {
    while (!done || ready.size) {
      // 定期检查任务状态；一旦被暂停或取消则立即中止在途请求，但仍尝试刷盘已连续查完的前缀
      const state = (await checkRepository.readStatus(pool, [job.id])).rows[0];
      if (!state || !["running", "queued"].includes(state.status)) {
        stopped = true;
        controller.abort();
      }
      // 上游结果允许乱序返回，但写库必须从 cursor 严格连续向后推进，避免重启时跳过未查完的条目
      const prefix = readyPrefix(ready, cursor);
      if (
        prefix.length &&
        (done ||
          stopped ||
          prefix.length >= size ||
          Date.now() - lastFlush >= flushMs)
      ) {
        const result = await finishResourceCheckBatch(
          pool,
          job,
          prefix,
          (Date.now() - lastFlush) / 1000,
        );
        if (!result.committed) {
          stopped = true;
          controller.abort();
          ready.clear();
        } else {
          for (const entry of prefix) ready.delete(entry.index);
          cursor += result.committed;
          lastFlush = Date.now();
        }
      }
      if (done && !ready.has(cursor)) break;
      if (!done) await Promise.race([work, scanSleep(controlIntervalMs)]);
    }
    return { completed: cursor, stopped };
  } finally {
    controller.abort();
    await work;
    signal?.removeEventListener("abort", abort);
  }
}

/**
 * 启动资源可用性检查的后台轮询执行器，使用独立会话级咨询锁保证单实例顺序执行
 * @param pool 数据库连接池
 * @param options 检查实现、准入策略、轮询间隔及窗口执行参数
 * @returns 带 stop() 停止方法的定时器句柄
 */
export function startResourceCheckRunner(
  pool: Pool,
  {
    inspect = inspectVideo,
    policy = bilibili.policy,
    tickIntervalMs = 2000,
    concurrency = Number(process.env.RESOURCE_CHECK_CONCURRENCY || 1),
    batchSize = 20,
    flushIntervalMs = 10000,
    controlIntervalMs = 250,
  }: Omit<CheckWindowOptions, "signal"> & { tickIntervalMs?: number } = {},
) {
  let busy = false;
  let stopping = false;
  let controller: AbortController | undefined;
  const tick = async () => {
    if (busy || stopping) return;
    busy = true;
    let lease: PoolClient | undefined;
    let locked = false;
    try {
      // 独立连接持有会话级咨询锁贯穿检查窗口；批量写结果另走短事务，避免长持曲库行锁
      lease = await pool.connect();
      locked = (await checkRepository.tryRunnerLock(lease)).rows[0]?.locked;
      if (!locked) return;
      controller = new AbortController();
      while (!stopping) {
        const job = (await checkRepository.readNextCheck(lease)).rows[0];
        if (!job) return;
        const item = job.items[job.completed];
        if (!item) return;
        const claimed = (
          await checkRepository.claimCheck(lease, [job.id, item.title])
        ).rows[0];
        if (!claimed) continue;
        const result = await runResourceCheckWindow(pool, job, {
          inspect,
          policy,
          concurrency,
          batchSize,
          flushIntervalMs,
          controlIntervalMs,
          signal: controller.signal,
        });
        if (result.stopped) return;
      }
    } catch (error) {
      console.error("Resource check:", (error as Error).message);
    } finally {
      try {
        if (locked) await checkRepository.releaseRunnerLock(lease!);
      } catch (error) {
        console.error("Resource check lease:", (error as Error).message);
      } finally {
        lease?.release();
        busy = false;
      }
    }
  };
  const timer = setInterval(
    () => void tick(),
    tickIntervalMs,
  ) as NodeJS.Timeout & { stop(): void };
  timer.unref();
  timer.stop = () => {
    stopping = true;
    clearInterval(timer);
    controller?.abort();
  };
  void tick();
  return timer;
}

/**
 * 检查单个稿件分组：若组内资源均无检查资格则直接跳过，否则按准入策略请求上游检查
 * @param index 分组在任务列表中的序号
 * @param item 待检查稿件分组
 * @param ineligible 预先筛选出的无需检查视频 ID 集合
 * @param inspect 视频检查函数
 * @param policy 上游请求限流准入策略
 * @param concurrency 窗口并发数
 * @param signal 用于响应暂停/取消的中止信号
 * @returns 带序号的检查结果条目
 */
async function inspectEntry(
  index: number,
  item: CheckItem,
  ineligible: Set<string>,
  inspect: typeof inspectVideo,
  policy: SearchAdmission,
  concurrency: number,
  signal: AbortSignal,
): Promise<CheckEntry> {
  const key = item.key;
  if (item.resources.every((target) => ineligible.has(target.videoId)))
    return {
      index,
      key,
      result: { skip: true, skipped: item.resources.length },
    };
  try {
    // 默认 inspectVideo 内部会为每次上游请求（含降级重试）申请准入槽位；
    // 若此处再外包一层 policy.run 会导致自身等待自己已占用的槽位死锁，因此仅对外部注入的测试桩外包准入控制
    let result: Inspection;
    if (inspect === inspectVideo)
      result = await inspect(key, { signal, policy, concurrency });
    else {
      const operation = () => inspect(key, { signal });
      result =
        concurrency > 1 && policy.runConcurrent
          ? await policy.runConcurrent(operation, signal, {
              maxConcurrency: concurrency,
            })
          : await policy.run(operation, signal);
    }
    return { index, key, result, checkedAt: new Date().toISOString() };
  } catch (error) {
    return {
      index,
      key,
      result: { error: (error as Error).message || "检测失败，请稍后重试" },
    };
  }
}

/**
 * 从乱序完成的就绪映射中提取从 cursor 开始连续不断的结果前缀
 * @param ready 已完成但尚未提交的检查结果映射（键为分组序号）
 * @param cursor 当前已提交的游标位置
 * @returns 可按序刷盘的连续检查条目数组
 */
function readyPrefix(ready: Map<number, CheckEntry>, cursor: number) {
  const prefix: CheckEntry[] = [];
  for (let index = cursor; ; index++) {
    const entry = ready.get(index);
    if (!entry) return prefix;
    prefix.push(entry);
  }
}
