import { createHash } from "node:crypto";
import { lstat, readFile, realpath, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { canonicalVocalUrl } from "@/modules/vocal/classification.js";

// 开始下载音频前要求工作目录所在磁盘至少剩余 1 GiB 可用空间
const minimumFreeBytes = 1024 ** 3;
// yt-dlp 写入最终音频文件路径的指针文件名
export const downloadPointer = "download-path.txt";

/**
 * 基于规范化视频链接（含分 P）计算 SHA-256 哈希，生成独立的音频缓存目录路径
 * @param work 人声检测工作根目录
 * @param url Bilibili 视频链接
 * @returns 该分 P 对应的缓存目录绝对路径
 */
export function vocalAudioDirectory(work: string, url: string) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  const key = createHash("sha256").update(canonical).digest("hex");
  return path.join(path.resolve(work), "audio", key);
}

/**
 * 从缓存目录的指针文件中读取 yt-dlp 落盘的最终音频路径并校验目录边界
 * @param directory 单条音频的缓存目录
 * @returns 位于该目录内的音频文件绝对路径
 */
export async function readDownloadPath(directory: string) {
  // yt-dlp 每次完成文件移动后会在指针文件末尾追加最终路径，取最后一行即可
  const contents = await readFile(
    path.join(directory, downloadPointer),
    "utf8",
  );
  const source = contents.trim().split("\n").at(-1);
  // 防止路径穿越指向缓存目录之外的任意文件
  if (!source?.startsWith(directory + path.sep))
    throw new Error("下载路径异常");
  return source;
}

/**
 * 检查指定缓存目录是否存在完整可用的已下载音频（指针与实际文件均存在才算命中）
 * @param directory 单条音频的缓存目录
 * @returns 命中缓存时返回音频文件路径，否则返回 null
 */
export async function cachedAudio(directory: string) {
  try {
    const source = await readDownloadPath(directory);
    await stat(source);
    return source;
  } catch {
    return null;
  }
}

/**
 * 校验工作目录所在文件系统的剩余可用空间是否满足下载下限
 * @param work 人声检测工作根目录
 */
export async function requireDownloadSpace(work: string) {
  const { bavail, bsize } = await statfs(work);
  if (bavail * bsize < minimumFreeBytes)
    throw new Error("服务器可用磁盘不足，请清理音频缓存后重试");
}

/**
 * 安全清理指定视频对应的音频缓存目录，拒绝操作符号链接或异常解析路径
 * @param work 人声检测工作根目录
 * @param url Bilibili 视频链接
 */
export async function cleanupVocalAudio(work: string, url: string) {
  const directory = vocalAudioDirectory(work, url);
  const audioRoot = path.dirname(directory);
  try {
    // 防御符号链接劫持：确认 audio 根目录既非软链也未被重定向到外部路径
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
