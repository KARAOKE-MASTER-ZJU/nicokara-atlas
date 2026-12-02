import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  stat,
  statfs,
} from "node:fs/promises";
import path from "node:path";
import { python, work } from "./config.js";
import {
  canonicalVocalUrl,
  harmony,
  needsReviewDuration,
} from "./classification.js";
import { vocalAudioDirectory } from "./files.js";
import { fetchPublicAudio } from "./public-audio.js";
import type { VocalItem, PreparedAudio } from "./model.js";

async function atomic(file: string, value: unknown) {
  const temp = file + ".tmp";
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, file);
}
function execute(
  command: string,
  args: string[],
  { signal, timeout = 600000 }: { signal?: AbortSignal; timeout?: number } = {},
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
        signal,
        stdio: ["ignore", "ignore", "pipe"],
      }),
      timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    let error = "";
    child.stderr.on("data", (chunk) => {
      error = (error + chunk).slice(-3000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(error || "下载失败，请稍后重试"));
    });
  });
}
export async function prepareAudio(
  item: VocalItem,
  signal: AbortSignal,
): Promise<PreparedAudio> {
  const url = canonicalVocalUrl(item.url);
  if (!url) throw new Error("不支持的视频链接");
  const directory = vocalAudioDirectory(work, url);
  await mkdir(directory, { recursive: true });
  const pointer = path.join(directory, "download-path.txt");
  let source: string | null;
  try {
    source = (await readFile(pointer, "utf8")).trim().split("\n").at(-1)!;
    if (!source.startsWith(directory + path.sep))
      throw new Error("Invalid audio path");
    await stat(source);
  } catch {
    source = null;
  }
  if (!source) {
    const disk = await statfs(work);
    if (disk.bavail * disk.bsize < 1024 ** 3)
      throw new Error("服务器可用磁盘不足，请清理音频缓存后重试");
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
      pointer,
    ];
    try {
      await execute(python, [...args, "--", url], { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (!/HTTP Error 412/.test((error as Error).message)) throw error;
      const info = await fetchPublicAudio(url, signal),
        infoFile = path.join(directory, "public-audio.json");
      await atomic(infoFile, info);
      await execute(python, [...args, "--load-info-json", infoFile], {
        signal,
      });
    }
    source = (await readFile(pointer, "utf8")).trim().split("\n").at(-1)!;
  }
  if (!source.startsWith(directory + path.sep)) throw new Error("下载路径异常");
  const info = JSON.parse(
    await readFile(path.join(directory, "source.info.json"), "utf8"),
  ) as { title?: string; description?: string; duration?: number };
  return {
    source,
    directory,
    duration: Number(info.duration) || 0,
    needsReview:
      harmony([info.title, info.description].join(" ")) ||
      needsReviewDuration(info.duration),
  };
}
