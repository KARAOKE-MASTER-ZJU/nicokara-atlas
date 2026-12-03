import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { python, work } from "@/modules/vocal/config.js";
import {
  canonicalVocalUrl,
  harmony,
  needsReviewDuration,
} from "@/modules/vocal/classification.js";
import type { PreparedAudio, VocalItem } from "@/modules/vocal/model.js";
import {
  cachedAudio,
  downloadPointer,
  readDownloadPath,
  requireDownloadSpace,
  vocalAudioDirectory,
} from "./cache.js";
import { fetchPublicAudio } from "./public-audio.js";

function runDownloader(
  directory: string,
  input: string[],
  signal: AbortSignal,
) {
  const args = [
    "-m",
    "yt_dlp",
    "--ignore-config",
    "--no-playlist",
    "--write-info-json",
    "--socket-timeout",
    "25",
    "--retries",
    "1",
    "--fragment-retries",
    "1",
    "-f",
    "bestaudio/best",
    "-o",
    path.join(directory, "source.%(ext)s"),
    "--print-to-file",
    "after_move:filepath",
    path.join(directory, downloadPointer),
    ...input,
  ];
  return new Promise<void>((resolve, reject) => {
    const child = spawn(python, args, {
      signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 600_000);
    let diagnostic = "";
    child.stderr.on("data", (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-3000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(diagnostic || "下载失败，请稍后重试"));
    });
  });
}

/** 下载指定分 P 并取回最终文件路径。下载器报告 HTTP 412 时，用同一分 P 的公开音频信息再试一次。 */
async function downloadAudio(
  workDirectory: string,
  directory: string,
  url: string,
  signal: AbortSignal,
) {
  await requireDownloadSpace(workDirectory);
  try {
    await runDownloader(directory, ["--", url], signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error && error.message.includes("HTTP Error 412")))
      throw error;
    const info = await fetchPublicAudio(url, signal);
    const file = path.join(directory, "public-audio.json");
    await writeFile(file + ".tmp", JSON.stringify(info));
    await rename(file + ".tmp", file);
    await runDownloader(directory, ["--load-info-json", file], signal);
  }
  return readDownloadPath(directory);
}

/** 为选定的分 P 准备模型可读的音频，能复用缓存就跳过下载。返回文件路径、源时长，以及和声或异常时长是否需要人工核对。 */
export async function prepareAudio(
  item: VocalItem,
  signal: AbortSignal,
  workDirectory = work,
): Promise<PreparedAudio> {
  const url = canonicalVocalUrl(item.url);
  if (!url) throw new Error("不支持的视频链接");
  const directory = vocalAudioDirectory(workDirectory, url);
  await mkdir(directory, { recursive: true });
  const source =
    (await cachedAudio(directory)) ??
    (await downloadAudio(workDirectory, directory, url, signal));
  const info = JSON.parse(
    await readFile(path.join(directory, "source.info.json"), "utf8"),
  ) as {
    title?: string;
    description?: string;
    duration?: number;
  };
  return {
    source,
    directory,
    duration: Number(info.duration) || 0,
    needsReview:
      harmony([info.title, info.description].join(" ")) ||
      needsReviewDuration(info.duration),
  };
}
