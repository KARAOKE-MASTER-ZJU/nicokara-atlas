import type { Pool } from "pg";
import { abortableSleep } from "@atlas/bilibili";
import type {
  JobFailure,
  ResourceJob,
} from "@/modules/resources/queue/model.js";
import { searchResources } from "./lookup.js";
import { monitorRunningJob } from "@/modules/resources/queue/monitor.js";
import type { SearchStep } from "./results.js";
import { saveSearchFailure, saveSearchSuccess } from "./results.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as searchRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

/**
 * 根据已完成游标计算下一首待搜索的歌曲步骤
 * @param job 当前搜索任务
 * @returns 下一步歌曲与下标；全部完成时返回 null
 */
export function nextResourceStep(job: ResourceJob) {
  const index = job.completed;
  return index < job.track_ids.length
    ? { trackId: job.track_ids[index], index }
    : null;
}

/**
 * 执行单首歌曲的搜索流程，并把结果或失败交给事务持久化函数
 * @param pool 数据库连接池
 * @param job 当前搜索任务
 * @param step 当前待搜歌曲与下标
 * @param now 获取当前毫秒时间戳的函数
 * @param wait 可中止的等待函数
 * @returns 本步正常收尾返回 true；任务被暂停或取消中断时返回 false
 */
async function searchOneTrack(
  pool: Pool,
  job: ResourceJob,
  step: SearchStep,
  now: () => number,
  wait: typeof abortableSleep,
) {
  const started = now();
  const songStarted = Date.now();
  // 启动任务状态监控，监听运行中途的暂停/取消操作以中止上游请求
  const monitor = await monitorRunningJob(pool, job.id);
  if (monitor.signal.aborted) return false;
  try {
    // 读取最新曲库中的歌名并更新任务当前处理标题，确保标题写入时任务仍在运行
    const current = await libraryRepository.readLibraryData(pool);
    const track = current!.tracks.find((track) => track.id === step.trackId);
    if (!track) throw Error("歌曲已删除");
    const title = await queueRepository.setRunningTitle(pool, [
      job.id,
      track.title,
    ]);
    if (!title.rows.length) return false;
    // 调用 B 站搜索并落库成功结果
    const result = await searchResources(
      { keyword: track.title, signal: monitor.signal },
      {
        waitUntil(task) {
          task.catch(() => {});
        },
      },
      { wait },
    );
    await saveSearchSuccess(pool, job, step, result.items || [], () =>
      Math.max(0, (now() - started) / 1000),
    );
  } catch (cause) {
    // 由暂停/取消触发的中止不记作搜索失败，直接交出执行权
    if (monitor.signal.aborted) return false;
    await saveSearchFailure(pool, job, step, cause as JobFailure, now);
  } finally {
    monitor.stop();
    console.info(
      "Resource song:",
      JSON.stringify({
        jobId: job.id,
        trackId: step.trackId,
        elapsedMs: Date.now() - songStarted,
        interrupted: monitor.signal.aborted,
      }),
    );
  }
  return true;
}

/**
 * 循环驱动搜索任务逐首执行，直至全部完成或被暂停/取消
 * @param pool 数据库连接池
 * @param first 刚认领到的初始任务快照
 * @param now 获取当前毫秒时间戳的函数
 * @param wait 可中止的等待函数
 */
export async function runSearchJob(
  pool: Pool,
  first: ResourceJob,
  now: () => number,
  wait: typeof abortableSleep,
) {
  let job = first;
  while (job.status === "running") {
    const step = nextResourceStep(job);
    if (!step) {
      await searchRepository.completeJobIfDone(pool, [job.id]);
      return;
    }
    if (!(await searchOneTrack(pool, job, step, now, wait))) return;
    // 每首完成后重读任务行，以感知运行期间被并发合并进来的新歌曲及最新状态
    job = (await queueRepository.readJob(pool, [job.id])).rows[0];
  }
}
