import { spawn } from "node:child_process";
import { metadataEntrypoint, resolveRuntimePaths } from "@/runtime-paths.js";
import type { MetadataSource } from "./model.js";
import { metadataUpdateResult } from "./metadata-report.js";

// 内存中仅保留子进程标准输出末尾 2MB，防止长时间采集撑爆内存
const reportTailLimit = 2 * 1024 * 1024;
// 单个元数据同步子进程的超时上限（4 小时）
const updateTimeoutMs = 4 * 60 * 60 * 1000;

// 元数据来源到对应采集入口脚本名的映射
const metadataScripts = {
  bandori: "bandori-server-update",
  llfans: "llfans-server-update",
  fuji: "fuji-server-update",
};

/**
 * 拉起独立 Node 子进程执行元数据同步脚本，并从标准输出末尾解析入库报告
 * @param source 元数据来源标识
 * @param paths 运行时路径配置，默认读取当前环境配置
 * @returns 汇总后的入库统计与展示摘要
 */
export function executeMetadata(
  source: MetadataSource | undefined,
  paths = resolveRuntimePaths(),
): Promise<ReturnType<typeof metadataUpdateResult>> {
  const script = source && metadataScripts[source];
  if (!script) throw Error("未知元数据来源");
  return new Promise((resolve, reject) => {
    let output = "";
    // 透传当前环境变量并补齐各数据源的默认输出目录
    const child = spawn(process.execPath, [metadataEntrypoint(script, paths)], {
      cwd: paths.root,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        BANDORI_OUTPUT_ROOT:
          process.env.BANDORI_OUTPUT_ROOT || "/var/lib/nicokara-atlas/metadata",
        LLFANS_OUT:
          process.env.LLFANS_OUT || "/var/lib/nicokara-atlas/metadata/llfans",
        FUJI_OUT:
          process.env.FUJI_OUT ||
          "/var/lib/nicokara-atlas/metadata/idolmaster-originals",
      },
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      // 实时转发进度日志到服务输出，但内存里只截留末尾窗口用于提取 JSON 报告
      output = (output + chunk).slice(-reportTailLimit);
    });
    // 超时后发送 SIGTERM 终止子进程并报错
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(Error("来源更新超时，请检查来源后重试"));
    }, updateTimeoutMs);
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(Error("来源更新失败，本次未完成全部同步；请稍后重试。"));
        return;
      }
      try {
        resolve(metadataUpdateResult(output));
      } catch (error) {
        reject(error);
      }
    });
  });
}
