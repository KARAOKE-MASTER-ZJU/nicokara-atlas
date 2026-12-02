import { spawn } from "node:child_process";
import {
  metadataEntrypoint,
  resolveRuntimePaths,
} from "../../runtime-paths.js";
import type { MetadataSource } from "./model.js";

interface ImportStats {
  addedTracks?: number;
  updatedTracks?: number;
  addedVersions?: number;
  updatedVersions?: number;
  pendingReviews?: number;
  changed?: boolean;
  resourceSearch?: { songs?: number };
}

const metadataScripts = {
  bandori: "bandori-server-update",
  llfans: "llfans-server-update",
  fuji: "fuji-server-update",
};
export function executeMetadata(
  source: MetadataSource,
  paths = resolveRuntimePaths(),
): Promise<ReturnType<typeof metadataUpdateResult>> {
  const script = metadataScripts[source];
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
      output = (output + chunk).slice(-2 * 1024 * 1024);
    });
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(Error("来源更新超时，请检查来源后重试"));
    }, 4 * 3600000);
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
export function metadataUpdateResult(output: string) {
  const reports: ImportStats[] = [];
  for (const line of output.split("\n")) {
    try {
      const value = JSON.parse(line) as Record<string, ImportStats | undefined>;
      for (const key of [
        "libraryImport",
        "songLibraryImport",
        "coverLibraryImport",
      ])
        if (value[key]) reports.push(value[key]!);
    } catch {
      /* Progress lines are not reports. */
    }
  }
  if (!reports.length)
    throw Error("数据库更新未返回导入统计，请检查运行报告。");
  const sum = (key: keyof Omit<ImportStats, "changed" | "resourceSearch">) =>
    reports.reduce(
      (total, report) =>
        total +
        ((key === "updatedTracks" || key === "updatedVersions") &&
        report.changed === false
          ? 0
          : Number(report[key]) || 0),
      0,
    );
  const stats = {
    addedTracks: sum("addedTracks"),
    updatedTracks: sum("updatedTracks"),
    addedVersions: sum("addedVersions"),
    updatedVersions: sum("updatedVersions"),
    pendingReviews: sum("pendingReviews"),
    searchSongs: reports.reduce(
      (n, r) => n + (r.resourceSearch?.songs || 0),
      0,
    ),
  };
  return {
    summary: `新增 ${stats.addedTracks} 首歌曲，更新 ${stats.updatedTracks} 首；新增 ${stats.addedVersions} 个原唱，更新 ${stats.updatedVersions} 个。${stats.pendingReviews ? "待核对 " + stats.pendingReviews + " 项。" : ""}${stats.searchSongs ? "已自动将 " + stats.searchSongs + " 首新歌加入资源搜索队列。" : "本次没有新歌，无需搜索资源。"}`,
    stats,
  };
}
