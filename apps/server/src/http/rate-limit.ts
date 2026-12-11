import type { IncomingHttpHeaders } from "node:http";

/**
 * 创建一分钟固定窗口限流器。默认按 IP 计数，传入账号 ID 时按账号计数。
 * @returns 限流检查函数，超限时抛出带 429 状态码的错误
 */
export function createRateLimit() {
  const limits = new Map<string, { count: number; until: number }>();
  return (
    headers: IncomingHttpHeaders,
    bucket: string,
    max: number,
    options?: { accountId: string; message: string },
  ) => {
    const key = `${bucket}:${options?.accountId ?? (headers["x-real-ip"] || "local")}`;
    const now = Date.now();
    // 窗口不存在或已过期时重置计数窗口（60 秒）
    let row = limits.get(key);
    if (!row || row.until < now) {
      row = { count: 0, until: now + 60000 };
      limits.set(key, row);
    }
    // 记录数超过阈值时顺带清理已过期条目，避免内存无限增长
    if (limits.size > 10000)
      for (const [k, v] of limits) if (v.until < now) limits.delete(k);
    if (++row.count > max)
      throw Object.assign(
        new Error(options?.message ?? "操作过于频繁，请稍后重试"),
        {
          status: 429,
        },
      );
  };
}
