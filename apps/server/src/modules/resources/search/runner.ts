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

export function nextResourceStep(job: ResourceJob) {
  const index = job.completed;
  return index < job.track_ids.length
    ? { trackId: job.track_ids[index], index }
    : null;
}

/** 用曲库里的当前歌名搜索一首歌，把候选视频或失败原因交给结果处理函数。搜索中途收到暂停或取消时停止本次请求。 */
async function searchOneTrack(
  pool: Pool,
  job: ResourceJob,
  step: SearchStep,
  now: () => number,
  wait: typeof abortableSleep,
) {
  const started = now();
  const songStarted = Date.now();
  const monitor = await monitorRunningJob(pool, job.id);
  if (monitor.signal.aborted) return false;
  try {
    const current = await libraryRepository.readLibraryData(pool);
    const track = current!.tracks.find((track) => track.id === step.trackId);
    if (!track) throw Error("歌曲已删除");
    const title = await queueRepository.setRunningTitle(pool, [
      job.id,
      track.title,
    ]);
    if (!title.rows.length) return false;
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

/** 从已完成数量定位下一首歌。每首结束后重读任务，运行期间合并进来的歌曲也会被处理。 */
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
    job = (await queueRepository.readJob(pool, [job.id])).rows[0];
  }
}
