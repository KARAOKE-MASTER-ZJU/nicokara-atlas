import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { key as metadataKey } from "@/modules/metadata/identity.js";

/**
 * 读取 JSON 文件，文件不存在时返回默认值
 * @param file 目标文件路径
 * @param fallback 文件不存在时的回退值
 * @returns 解析后的 JSON 数据或回退值
 */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return fallback;
    throw error;
  }
}

/**
 * 通过临时文件加 rename 原子写入 JSON，避免半写损坏快照
 * @param file 目标文件路径
 * @param value 待序列化的对象
 */
export async function atomicJson(file: string, value: unknown): Promise<void> {
  const temporary = file + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, file);
}

// 持久化在磁盘上的外部响应快照
export interface ResponseSnapshot<T> {
  url: string;
  time: number;
  collectedAt: string;
  etag: string | null;
  data: T;
  cached?: boolean;
}

/**
 * 读取指定 URL 对应的本地响应快照及缓存文件路径
 * @param directory 缓存目录
 * @param url 请求 URL
 * @returns 快照文件路径与已缓存内容（无缓存时为 null）
 */
export async function readResponseSnapshot<T>(directory: string, url: string) {
  await mkdir(directory, { recursive: true });
  const file = join(directory, metadataKey(url) + ".json");
  const cached = await readJson<ResponseSnapshot<T> | null>(file, null);
  return { file, cached };
}
