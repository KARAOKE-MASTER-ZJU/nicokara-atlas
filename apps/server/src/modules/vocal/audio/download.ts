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

/**
 * 调用 Python `yt_dlp` 子进程下载最佳音轨并输出 `source.info.json` 与路径指针文件
 * @param directory 单条音频的缓存目录
 * @param input 传给 yt-dlp 的输入参数（URL 或 `--load-info-json` 文件路径）
 * @param signal 取消信号
 * @returns 下载完成时 resolve 的 Promise
 */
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
    // 单次下载超过 10 分钟强制 SIGKILL，避免网络僵死长期阻塞队列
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

/**
 * 检查磁盘空间并下载指定分 P 音频；遇到 Bilibili HTTP 412 风控时回退用公开音频接口重试
 * @param workDirectory 人声检测工作根目录
 * @param directory 该分 P 对应的缓存目录
 * @param url 规范化后的 Bilibili 视频链接
 * @param signal 取消信号
 * @returns 下载落盘后的本地音频文件绝对路径
 */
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
    // 仅在 yt-dlp 直连触发 HTTP 412 时，改走 Bilibili 公开接口拉取 DASH 音频流 JSON 再下载
    if (!(error instanceof Error && error.message.includes("HTTP Error 412")))
      throw error;
    const info = await fetchPublicAudio(url, signal);
    const file = path.join(directory, "public-audio.json");
    // 先写临时文件再原子重命名，避免中途中断留下半截 JSON
    await writeFile(file + ".tmp", JSON.stringify(info));
    await rename(file + ".tmp", file);
    await runDownloader(directory, ["--load-info-json", file], signal);
  }
  return readDownloadPath(directory);
}

/**
 * 为待检测条目准备本地音频文件（优先复用缓存），并读取元信息判定是否需直接转人工核对
 * @param item 人声检测任务条目
 * @param signal 取消信号
 * @param workDirectory 人声检测工作根目录，默认取全局配置
 * @returns 本地音频路径、目录、源时长及是否需人工核对标记
 */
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
    // 标题或简介提及和声，或音频时长超出正常单曲区间时跳过模型直接转人工核对
    needsReview:
      harmony([info.title, info.description].join(" ")) ||
      needsReviewDuration(info.duration),
  };
}
