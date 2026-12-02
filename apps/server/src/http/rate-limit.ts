import type { IncomingHttpHeaders } from "node:http";

export function createRateLimit() {
  const limits = new Map<string, { count: number; until: number }>();
  return (headers: IncomingHttpHeaders, bucket: string, max: number) => {
    const ip = headers["x-real-ip"] || "local";
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    let row = limits.get(key);
    if (!row || row.until < now) {
      row = { count: 0, until: now + 60000 };
      limits.set(key, row);
    }
    if (limits.size > 10000)
      for (const [k, v] of limits) if (v.until < now) limits.delete(k);
    if (++row.count > max)
      throw Object.assign(new Error("操作过于频繁，请稍后重试"), {
        status: 429,
      });
  };
}
