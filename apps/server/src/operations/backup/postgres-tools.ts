import { spawn } from "node:child_process";
import { once } from "node:events";
import type { FileHandle } from "node:fs/promises";

/** 将站点连接串转为 PostgreSQL 客户端读取的环境变量。 */
export function databaseEnvironment(env: NodeJS.ProcessEnv) {
  const url = new URL(env.DATABASE_URL!);
  return {
    ...env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
  };
}

/** 导出时将标准输出接到归档文件，恢复时从标准输入读取归档。诊断信息写到标准错误。 */
export async function runPostgresTool(
  command: string,
  args: string[],
  {
    env,
    timeout,
    input,
    output,
  }: {
    env: NodeJS.ProcessEnv;
    timeout: number;
    input?: FileHandle;
    output?: FileHandle;
  },
) {
  const child = spawn(command, args, {
    env,
    stdio: [input?.fd ?? "ignore", output?.fd ?? "ignore", "inherit"],
  });
  // 工具不存在时也要清理定时器，让命令报错后立即退出。
  const timer = setTimeout(() => child.kill(), timeout);
  try {
    const [code, signal] = await once(child, "close");
    if (code !== 0)
      throw new Error(`${command} failed (${signal || `exit code ${code}`})`);
  } finally {
    clearTimeout(timer);
  }
}
