import * as repository from "@/modules/schedules/execution-repository.js";
import { scheduleSchema } from "@/modules/schedules/repository.js";
import { createPool } from "@/infra/db/database.js";
import { createScheduleDispatcher } from "@/modules/schedules/dispatcher.js";
import { runScheduledTask } from "@/modules/schedules/run-task.js";
import { executeMetadata } from "@/modules/schedules/metadata-process.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";
/** 取得调度进程的独占锁，把上次中断的执行记为失败，然后认领到期计划。收到退出信号后等已派出的工作结束。 */
export async function main(_args: readonly string[]) {
  const pool = createPool();
  // 单独保留这条数据库连接来持有进程锁，进程退出时 PostgreSQL 会随连接释放它。
  const lock = await pool.connect();
  await pool.query(scheduleSchema);
  if (!(await repository.tryRunnerLock(lock)).rows[0].locked)
    throw Error("Scheduler already running");
  lock.on("error", () => process.exit(1));
  await repository.recoverInterruptedTasks(pool);
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      stopping = true;
    });
  console.log("Scheduled task worker ready");
  const paths = resolveRuntimePaths();
  const dispatcher = createScheduleDispatcher(pool, {
    runTask: (taskPool, task) =>
      runScheduledTask(taskPool, task, {
        runMetadata: (source) => executeMetadata(source, paths),
      }),
  });
  while (!stopping) {
    try {
      const worked = await dispatcher.tick();
      if (worked) continue;
    } catch (error) {
      // 若执行结果没能写回，让 systemd 重启进程。下次启动会把遗留的 running 记录标为失败，用户可重新执行。
      console.error("Schedule tick:", (error as Error).message);
      process.exit(1);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10000));
  }
  await dispatcher.drain();
  await repository.releaseRunnerLock(lock);
  lock.release();
  await pool.end();
}

if (import.meta.main) await main(process.argv.slice(2));
