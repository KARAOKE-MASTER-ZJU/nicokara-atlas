import { initializeRuntime } from "./runtime.js";
import { resolveRuntimePaths } from "./runtime-paths.js";
import { checkDatabase, createPool } from "./infra/db/database.js";
import { createHttpApp } from "./http/app.js";
import { logFault } from "./http/logging.js";

/**
 * 主函数，用于启动应用
 * @param _args 命令行参数
 */
export async function main(_args: readonly string[]) {
  // 创建数据库连接池
  const pool = createPool();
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
    await initializeRuntime(pool, readOnly, app.log);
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

// 如果当前模块是主模块，则调用主函数并传入命令行参数
// slice(2) 是为了去掉前两个参数（node 可执行文件路径和脚本路径），只保留用户传入的参数
if (import.meta.main) await main(process.argv.slice(2));
