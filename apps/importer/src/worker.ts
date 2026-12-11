import type { Atlas, Job } from "./atlas.ts";
import type { Collector, Http, Progress } from "./model.ts";

export const VERSION = "0.1.0";
const HEARTBEAT_MS = 60_000;
const CLAIM_WAIT_SECONDS = 25;
// 进度最多每隔这么久报一次
const PROGRESS_MS = 5_000;

/**
 * 执行一个采集任务：采集 → 交目录 → 报结束。出错时报失败，不抛出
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
  try {
    if (!collector) throw new Error("没有这个企划的采集器：" + source);
    let reportedAt = 0;
    const catalog = await collector.collect(
      http,
      (progress) => {
        last = progress;
        if (Date.now() - reportedAt < PROGRESS_MS) return;
        reportedAt = Date.now();
        void atlas.progress(job.id, progress).catch(() => {});
      },
      { known: atlas.known },
    );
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
    log(`${job.label} 失败：${message}`);
    await atlas
      .finish(job.id, { status: "failed", error: message, progress: last })
      .catch(() => {});
  }
}

/**
 * 常驻：定时心跳，长轮询领任务并执行。stop 信号触发后执行完当前任务退出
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
  retryMs?: number;
}) {
  const capabilities = collectors.map((item) => "import:" + item.source);
  let beatAt = 0;
  const beat = async () => {
    if (Date.now() - beatAt < HEARTBEAT_MS) return;
    await atlas.heartbeat(VERSION, capabilities);
    beatAt = Date.now();
  };
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  log("导入程序已启动：" + capabilities.join("、"));
  while (!signal?.aborted) {
    try {
      await beat();
      const job = await atlas.claim(CLAIM_WAIT_SECONDS, signal);
      if (job) {
        log("领到任务：" + job.label);
        await runJob(atlas, job, collectors, http, log);
      }
    } catch (error) {
      if (signal?.aborted) break;
      log("连接本站失败：" + (error as Error).message);
      beatAt = 0;
      await pause(retryMs);
    }
  }
}
