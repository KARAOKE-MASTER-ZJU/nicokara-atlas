import { spawn } from "node:child_process";
import {
  metadataEntrypoint,
  resolveRuntimePaths,
} from "../../runtime-paths.js";
import type { MetadataSource } from "./model.js";
import { metadataUpdateResult } from "./metadata-report.js";

const reportTailLimit = 2 * 1024 * 1024;
const updateTimeoutMs = 4 * 60 * 60 * 1000;

const metadataScripts = {
  bandori: "bandori-server-update",
  llfans: "llfans-server-update",
  fuji: "fuji-server-update",
};

export function executeMetadata(
  source: MetadataSource | undefined,
  paths = resolveRuntimePaths(),
): Promise<ReturnType<typeof metadataUpdateResult>> {
  const script = source && metadataScripts[source];
  if (!script) throw Error("未知元数据来源");
  return new Promise((resolve, reject) => {
    let output = "";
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
      // Keep progress visible in the service journal but retain only the report tail in memory.
      output = (output + chunk).slice(-reportTailLimit);
    });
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
