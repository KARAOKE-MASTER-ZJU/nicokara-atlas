import type { Pool } from "pg";
import { setRoleByUsername } from "./modules/accounts/repository.js";
import { initializeRuntime } from "./runtime.js";
import { resolveRuntimePaths } from "./runtime-paths.js";
import { checkDatabase, createPool } from "./infra/db/database.js";
import { createHttpApp } from "./http/app.js";
import { logFault } from "./http/logging.js";

/** 给已注册账号改分级，退出码供命令行调用方判断是否成功。 */
async function roleCommand(args: readonly string[], connect: () => Pool) {
  const [command, username, role] = args;
  if (command !== "role" || args.length !== 3 || !username?.trim()) {
    console.error("命令格式不正确，请使用 role <用户名> <admin|trusted|user>");
    return 1;
  }
  if (role !== "admin" && role !== "trusted" && role !== "user") {
    console.error("角色无效，请指定 admin、trusted 或 user");
    return 1;
  }
  let pool: Pool | undefined;
  try {
    pool = connect();
    const account = await setRoleByUsername(pool, username.trim(), role);
    if (!account) {
      console.error("未找到账号，请确认用户名或先在站点注册");
      return 1;
    }
    console.log(`账号 ${account.username} 的角色已设为 ${role}`);
    return 0;
  } catch (error) {
    console.error(
      `无法更新账号角色，请检查 DATABASE_URL、账号表和数据库写权限：${String(error)}`,
    );
    return 1;
  } finally {
    await pool?.end();
  }
}

/** 带参数时执行维护命令，无参数时启动站点。 */
export async function main(args: readonly string[], connect = createPool) {
  if (args.length) return roleCommand(args, connect);
  const pool = connect();
  const readOnly = process.env.READ_ONLY === "true";

  // 创建 HTTP 应用实例，传入数据库连接池和配置选项
  const app = createHttpApp(pool, {
    // 静态资源目录，使用运行时路径解析函数获取
    assetDirectory: resolveRuntimePaths().webDirectory,
    // 只读模式，允许通过环境变量配置
    readOnly,
    // 允许的跨域请求来源，使用环境变量配置，默认允许本地开发地址
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ||
      "http://127.0.0.1:8787,http://localhost:8787"
    )
      .split(",")
      .filter(Boolean),
  });

  // 检查数据库连接和初始化运行时环境，然后启动 HTTP 服务器监听指定端口
  try {
    // 检查数据库连接是否正常
    await checkDatabase(pool);
    // 初始化运行时环境，包括加载配置和资源
    await initializeRuntime(pool, readOnly);
    // 启动 HTTP 服务器，监听指定端口和地址
    await app.listen({
      port: Number(process.env.PORT || 8788),
      host: process.env.LISTEN_HOST || "127.0.0.1",
    });
    app.log.info("NICOKARA ECS API ready");
  } catch (error) {
    // 启动失败时记录故障日志，释放连接池并以失败码退出
    logFault(app.log, "ECS API startup failed", error);
    await pool.end().catch(() => {});
    process.exit(1);
  }

  // 处理进程信号，优雅关闭应用和数据库连接池
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      void app
        .close()
        .catch((error) => logFault(app.log, "ECS API close failed", error))
        .finally(() => {
          pool.end().finally(() => process.exit(0));
        });
      // 兜底超时：10 秒内未能完成优雅关闭则强制退出，unref 避免阻止正常退出
      setTimeout(() => process.exit(1), 10000).unref();
    });
}

if (import.meta.main) {
  const exitCode = await main(process.argv.slice(2));
  if (exitCode !== undefined) process.exitCode = exitCode;
}
