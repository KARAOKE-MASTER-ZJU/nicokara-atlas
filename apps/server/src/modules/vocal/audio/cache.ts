import { createHash } from "node:crypto";
import { lstat, readFile, realpath, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { canonicalVocalUrl } from "@/modules/vocal/classification.js";

const minimumFreeBytes = 1024 ** 3;
export const downloadPointer = "download-path.txt";

/** 用规范化后的视频链接生成缓存目录。链接中的分 P 参与计算，同一视频的不同音轨各用自己的目录。 */
export function vocalAudioDirectory(work: string, url: string) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  const key = createHash("sha256").update(canonical).digest("hex");
  return path.join(path.resolve(work), "audio", key);
}

export async function readDownloadPath(directory: string) {
  // yt-dlp appends the final filename after moving each download.
  const contents = await readFile(
    path.join(directory, downloadPointer),
    "utf8",
  );
  const source = contents.trim().split("\n").at(-1);
  if (!source?.startsWith(directory + path.sep))
    throw new Error("下载路径异常");
  return source;
}

/** 根据下载器记录的最终路径检查缓存。只有指针和音频文件都存在才返回路径，下载中断留下的孤立指针视为未命中。 */
export async function cachedAudio(directory: string) {
  try {
    const source = await readDownloadPath(directory);
    await stat(source);
    return source;
  } catch {
    return null;
  }
}

export async function requireDownloadSpace(work: string) {
  const { bavail, bsize } = await statfs(work);
  if (bavail * bsize < minimumFreeBytes)
    throw new Error("服务器可用磁盘不足，请清理音频缓存后重试");
}

export async function cleanupVocalAudio(work: string, url: string) {
  const directory = vocalAudioDirectory(work, url);
  const audioRoot = path.dirname(directory);
  try {
    if (
      (await lstat(audioRoot)).isSymbolicLink() ||
      (await realpath(audioRoot)) !== audioRoot
    )
      throw new Error("音频工作目录路径异常，拒绝清理");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await rm(directory, { recursive: true, force: true });
}
