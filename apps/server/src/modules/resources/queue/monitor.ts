import type { Pool } from "pg";
import * as queueRepository from "./repository.js";

/**
 * 监控运行中任务的状态，一旦被暂停或取消则立即中止关联的请求信号
 * @param pool 数据库连接池
 * @param jobId 任务 ID
 * @returns 包含中止信号和停止监控方法的控制器对象
 */
export async function monitorRunningJob(pool: Pool, jobId: string) {
  const controller = new AbortController();
  let checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const state = (await queueRepository.readStatus(pool, [jobId])).rows[0];
      if (state?.status !== "running") controller.abort();
    } catch (error) {
      controller.abort(error);
    } finally {
      checking = false;
    }
  }
  // 发起上游请求前先同步校验一次状态，防止已暂停的任务继续触发新请求；随后每秒轮询监控在途请求
  await check();
  const timer = controller.signal.aborted
    ? undefined
    : setInterval(check, 1000);
  return { signal: controller.signal, stop: () => clearInterval(timer) };
}
