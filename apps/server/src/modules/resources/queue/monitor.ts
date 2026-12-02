import type { Pool } from "pg";
import * as queueRepository from "./repository.js";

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
  // A paused job should never start a new upstream request. Keep watching while one is in flight.
  await check();
  const timer = controller.signal.aborted
    ? undefined
    : setInterval(check, 1000);
  return { signal: controller.signal, stop: () => clearInterval(timer) };
}
