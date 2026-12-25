import timers from "node:timers/promises";
import type { Atlas, Job } from "./atlas.ts";
import type { Collector, Http, Progress } from "./model.ts";

export const VERSION = "0.1.0";
const HEARTBEAT_MS = 60_000;
// 进度最多每隔这么久报一次
const PROGRESS_MS = 5_000;

// 本站答复任务已经不归自己（多半是被管理员取消）
const isLost = (error: unknown) =>
  (error as { code?: unknown }).code === "JOB_LOST";

/**
 * 执行一个采集任务：采集 → 交目录 → 报结束。出错时报失败，不抛出。
 * 汇报时得知任务已经不归自己，就停下，不交目录也不报失败
 */
export async function runJob(
  atlas: Atlas,
  job: Job,
  collectors: readonly Collector[],
  http: Http,
  log: (message: string) => void = () => {},
) {
  const source = String(job.params.source ?? job.kind.replace(/^import:/, ""));
  const collector = collectors.find((item) => item.source === source);
  let last: Progress = { done: 0, total: 0 };
  let lost: Error | undefined;
  try {
    if (!collector) throw new Error("没有这个企划的采集器：" + source);
    let reportedAt = 0;
    const catalog = await collector.collect(
      http,
      (progress) => {
        if (lost) throw lost;
        last = progress;
        if (Date.now() - reportedAt < PROGRESS_MS) return;
        reportedAt = Date.now();
        void atlas.progress(job.id, progress).catch((error: Error) => {
          if (isLost(error)) lost = error;
        });
      },
      { known: atlas.known },
    );
    if (lost) throw lost;
    const summary = await atlas.submitCatalog(catalog, job.id);
    log(
      `${collector.name}：目录 ${catalog.songs.length} 首，新歌 ${summary?.newSongs ?? 0} 首`,
    );
    await atlas.finish(job.id, {
      status: "done",
      progress: last,
      result: { catalog: summary?.id, songs: catalog.songs.length },
    });
  } catch (error) {
    const message = (error as Error).message || "采集失败";
    if (isLost(error)) {
      log(`${job.label} 已停止：${message}`);
      return;
    }
    log(`${job.label} 失败：${message}`);
    await atlas
      .finish(job.id, { status: "failed", error: message, progress: last })
      .catch(() => {});
  }
}

/**
 * 常驻：定时心跳，轮询领任务并执行。stop 信号触发后执行完当前任务退出
 */
export async function runWorker({
  atlas,
  collectors,
  http,
  signal,
  log = console.log,
  retryMs = 30_000,
}: {
  atlas: Atlas;
  collectors: readonly Collector[];
  http: Http;
  signal?: AbortSignal;
  log?: (message: string) => void;
  // 空队列或连接失败时，到下次领取的间隔
  retryMs?: number;
}) {
  const capabilities = collectors.map((item) => "import:" + item.source);
  let beatAt = 0;
  const beat = async () => {
    if (Date.now() - beatAt < HEARTBEAT_MS) return;
    await atlas.heartbeat(VERSION, capabilities);
    beatAt = Date.now();
  };
  log("导入程序已启动：" + capabilities.join("、"));
  while (!signal?.aborted) {
    try {
      await beat();
      const job = await atlas.claim(signal);
      if (job) {
        log("领到任务：" + job.label);
        await runJob(atlas, job, collectors, http, log);
        continue;
      }
    } catch (error) {
      if (signal?.aborted) break;
      log("连接本站失败：" + (error as Error).message);
      beatAt = 0;
    }
    try {
      await timers.setTimeout(retryMs, undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}
