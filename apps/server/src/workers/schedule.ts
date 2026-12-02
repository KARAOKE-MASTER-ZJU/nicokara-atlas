import * as repository from "../domains/schedules/repository.js";
import { createPool } from "../infra/db/database.js";
import {
  createScheduleDispatcher,
  runScheduledTask,
} from "../domains/schedules/dispatcher.js";
import { executeMetadata } from "../domains/schedules/metadata-process.js";
import { resolveRuntimePaths } from "../runtime-paths.js";
export async function main(_args: readonly string[]) {
  const pool = createPool(),
    lock = await pool.connect();
  await repository.ensureScheduleSchema(pool);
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
      // A lost result write must not leave a claimed task running forever.
      // systemd restarts the worker; startup marks interrupted claims retryable.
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
