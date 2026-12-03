import { createHash } from "node:crypto";

/**
 * 根据多个标识片段生成稳定的 32 位哈希 ID（曲库记录与磁盘缓存文件名共用，即使单参数也按数组序列化以兼容历史缓存）
 * @param parts 参与哈希的标识片段列表
 * @returns SHA-256 截断后的 32 位十六进制字符串
 */
export function key(...parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 32);
}
