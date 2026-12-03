import * as repository from "@/modules/schedules/execution-repository.js";
import { scheduleSchema } from "@/modules/schedules/repository.js";
import { createPool } from "@/infra/db/database.js";
import { createScheduleDispatcher } from "@/modules/schedules/dispatcher.js";
import { runScheduledTask } from "@/modules/schedules/run-task.js";
import { executeMetadata } from "@/modules/schedules/metadata-process.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";
/**
 * 启动独立的定时调度 worker 进程：抢占独占锁、恢复中断任务并循环派发到期计划
 * @param _args 命令行参数
 */
export async function main(_args: readonly string[]) {
  const pool = createPool();
  // 单独保留这条数据库连接来持有进程锁，进程退出时 PostgreSQL 会随连接释放它。
  const lock = await pool.connect();
  await pool.query(scheduleSchema);
  if (!(await repository.tryRunnerLock(lock)).rows[0].locked)
    throw Error("Scheduler already running");
  // 独占锁连接异常断开时立即退出，避免出现双实例并发调度
  lock.on("error", () => process.exit(1));
  // 将上次进程异常中断遗留的 running 记录标记为失败
  await repository.recoverInterruptedTasks(pool);
  // 监听退出信号，停止派发新任务并等待进行中的任务收尾
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      stopping = true;
    });
  console.log("Scheduled task worker ready");
  const paths = resolveRuntimePaths();
  // 创建调度派发器，接入元数据子进程执行器
  const dispatcher = createScheduleDispatcher(pool, {
    runTask: (taskPool, task) =>
      runScheduledTask(taskPool, task, {
        runMetadata: (source) => executeMetadata(source, paths),
      }),
  });
  // 轮询认领到期任务：有任务时立即继续下一轮，空闲时休眠 10 秒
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
  // 等待已派发的任务全部结束后再释放独占锁与连接池
  await dispatcher.drain();
  await repository.releaseRunnerLock(lock);
  lock.release();
  await pool.end();
}

// 作为主模块运行时启动调度进程
if (import.meta.main) await main(process.argv.slice(2));
