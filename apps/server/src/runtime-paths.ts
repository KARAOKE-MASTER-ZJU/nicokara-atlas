import { existsSync, readFileSync } from "node:fs";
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
 * @returns 运行时所需的项目目录、静态资源、数据库 schema 及人声检测脚本路径集合
 */
export function resolveRuntimePaths() {
  const checkout = checkoutRoot();
  const root = checkout ?? dirname(serverDirectory);
  const schemaDirectory = checkout
    ? join(serverDirectory, "resources")
    : serverDirectory;
  const vocalDirectory = join(root, "scripts", "vocal-detect");
  return {
    root, // 项目根目录
    webDirectory: join(root, "dist"), // Web 静态资源目录，在root下的dist目录
    checkoutRoot: checkout, // 如果存在 checkout，则返回其路径，否则为 undefined
    metadataCredits: join(
      checkout ? schemaDirectory : join(root, "scripts", "metadata"),
      "bandori-moegirl-original-credits.json",
    ), // 元数据原始版权信息文件路径
    schema: join(schemaDirectory, "schema.sql"), // 数据库模式文件路径
    metadataSchema: join(schemaDirectory, "metadata-schema.sql"), // 元数据模式文件路径
    vocalEntrypoint: join(vocalDirectory, "try_panns.py"), // Vocal 入口点文件路径
    vocalPolicy: join(vocalDirectory, "panns-policy.json"), // Vocal 策略文件路径
  };
}

/**
 * 解析指定元数据脚本的入口文件路径（兼容开发态与发布态目录布局）
 * @param name 元数据脚本名称（不含扩展名）
 * @param paths 运行时路径集合，默认实时解析
 * @returns 元数据入口文件的绝对路径
 */
export function metadataEntrypoint(
  name: string,
  paths = resolveRuntimePaths(),
) {
  const releasePath = "scripts/metadata/" + name + ".mjs";
  // 发布态直接使用打包后的脚本路径
  if (!paths.checkoutRoot) return join(paths.root, releasePath);
  // 开发态读取发布清单映射，保证调整源码入口时只需维护一份路径配置
  const manifest: { releasePath: string; entrypoint?: string }[] = JSON.parse(
    readFileSync(
      join(paths.checkoutRoot, "ops/ecs/release-files.json"),
      "utf8",
    ),
  );
  const entry = manifest.find(
    (file) => file.releasePath === releasePath,
  )?.entrypoint;
  if (!entry) throw new Error("Unknown metadata entrypoint: " + name);
  return join(paths.checkoutRoot, "apps", entry);
}
