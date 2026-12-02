import { createHash } from "node:crypto";
import { rm, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { canonicalVocalUrl } from "./classification.js";

export function vocalAudioDirectory(work: string, url: string) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw Error("不支持的视频链接");
  return path.join(
    path.resolve(work),
    "audio",
    createHash("sha256").update(canonical).digest("hex"),
  );
}

export async function cleanupVocalAudio(work: string, url: string) {
  const directory = vocalAudioDirectory(work, url),
    audioRoot = path.dirname(directory);
  try {
    if (
      (await lstat(audioRoot)).isSymbolicLink() ||
      (await realpath(audioRoot)) !== audioRoot
    )
      throw Error("音频工作目录路径异常，拒绝清理");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await rm(directory, { recursive: true, force: true });
}
