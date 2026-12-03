import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 开发态和发布态下，本模块都直接位于 server 构建目录的下一级
const serverDirectory = resolve(fileURLToPath(new URL("../", import.meta.url)));

/**
 * 向上查找 monorepo 检出根目录（通过 apps/server 与 pnpm-workspace.yaml 判断）
 * @returns 检出根目录路径；发布态找不到时返回 undefined
 */
function checkoutRoot() {
  for (
    let directory = dirname(serverDirectory);
    ;
    directory = dirname(directory)
  ) {
    if (
      join(directory, "apps", "server") === serverDirectory &&
      existsSync(join(directory, "pnpm-workspace.yaml"))
    )
      return directory;
    if (directory === dirname(directory)) return undefined;
  }
}

/**
 * 解析运行时路径
 * @returns 运行时所需的项目目录、静态资源与数据库 schema 路径
 */
export function resolveRuntimePaths() {
  const checkout = checkoutRoot();
  const root = checkout ?? dirname(serverDirectory);
  const schemaDirectory = checkout
    ? join(serverDirectory, "resources")
    : serverDirectory;
  return {
    root, // 项目根目录
    webDirectory: join(root, "dist"), // Web 静态资源目录，在root下的dist目录
    checkoutRoot: checkout, // 如果存在 checkout，则返回其路径，否则为 undefined
    schema: join(schemaDirectory, "schema.sql"), // 数据库模式文件路径
  };
}
