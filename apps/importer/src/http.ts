import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Http } from "./model.ts";

/**
 * 对外部数据库的礼貌请求：串行、两次请求之间至少隔 interval 毫秒、单次超时、
 * 遇到验证码或拦截页直接报错停下，不重试硬闯。可选本地缓存，减少重复抓取
 */
export function createHttp({
  fetcher = fetch,
  interval = 1500,
  timeout = 60_000,
  userAgent = "nicokara-atlas-importer",
  cacheDir,
  sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  fetcher?: typeof fetch;
  interval?: number;
  timeout?: number;
  userAgent?: string;
  cacheDir?: string;
  sleep?: (ms: number) => Promise<unknown>;
} = {}): Http {
  let last = 0;
  let queue = Promise.resolve();
  const cacheFile = (url: string) =>
    path.join(
      cacheDir!,
      createHash("sha256").update(url).digest("hex").slice(0, 32) + ".txt",
    );

  async function cached(url: string, days: number) {
    try {
      const file = cacheFile(url);
      if ((await stat(file)).mtimeMs + days * 86400_000 < Date.now()) return;
      return await readFile(file, "utf8");
    } catch {
      return undefined;
    }
  }

  async function request(url: string, init: RequestInit) {
    const wait = Math.max(0, last + interval - Date.now());
    if (wait) await sleep(wait);
    last = Date.now();
    const response = await fetcher(url, {
      ...init,
      headers: { "User-Agent": userAgent, ...init.headers },
      signal: AbortSignal.timeout(timeout),
    });
    const body = await response.text();
    if (/captcha|access denied|just a moment/i.test(body.slice(0, 2000)))
      throw new Error(`被拦截：${url} HTTP ${response.status}`);
    if (!response.ok)
      throw new Error(`${url} HTTP ${response.status}：${body.slice(0, 200)}`);
    return body;
  }

  async function text(
    url: string,
    { init = {}, cacheDays }: { init?: RequestInit; cacheDays?: number } = {},
  ) {
    const cacheable =
      !!cacheDir && !!cacheDays && (init.method ?? "GET") === "GET";
    if (cacheable) {
      const hit = await cached(url, cacheDays);
      if (hit !== undefined) return hit;
    }
    // 串行：同一时间只有一个请求在途
    const result = queue.then(() => request(url, init));
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    const body = await result;
    if (cacheable) {
      await mkdir(cacheDir!, { recursive: true });
      await writeFile(cacheFile(url), body);
    }
    return body;
  }

  return {
    text,
    async json<T>(url: string, options = {}) {
      const body = await text(url, options);
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new Error("响应不是 JSON：" + url);
      }
    },
  };
}
