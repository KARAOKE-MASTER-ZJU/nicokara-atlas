import { initializeRuntime } from "./runtime.js";
import { resolveRuntimePaths } from "./runtime-paths.js";
import { checkDatabase, createPool } from "./infra/db/database.js";
import { createHttpApp } from "./http/app.js";
import { logFault } from "./http/logging.js";

/** 检查 PostgreSQL 连接并启动后台队列，然后开始监听 HTTP 请求。关闭服务时先停止接收请求，再释放数据库连接。 */
export async function main(_args: readonly string[]) {
  const pool = createPool();
  const app = createHttpApp(pool, {
    assetDirectory: resolveRuntimePaths().webDirectory,
    readOnly: process.env.READ_ONLY === "true",
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ||
      "http://127.0.0.1:8787,http://localhost:8787"
    )
      .split(",")
      .filter(Boolean),
  });
  try {
    await checkDatabase(pool);
    await initializeRuntime(pool);
    await app.listen({
      port: Number(process.env.PORT || 8788),
      host: "127.0.0.1",
    });
    app.log.info("NICOKARA ECS API ready");
  } catch (error) {
    logFault(app.log, "ECS API startup failed", error);
    await pool.end().catch(() => {});
    process.exit(1);
  }
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      void app
        .close()
        .catch((error) => logFault(app.log, "ECS API close failed", error))
        .finally(() => {
          pool.end().finally(() => process.exit(0));
        });
      setTimeout(() => process.exit(1), 10000).unref();
    });
}

if (import.meta.main) await main(process.argv.slice(2));
