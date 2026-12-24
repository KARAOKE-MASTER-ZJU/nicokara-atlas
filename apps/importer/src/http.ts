import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Http } from "./model.ts";

class RetryableNetworkError extends Error {}

const connectionErrors: Record<string, string> = {
  ETIMEDOUT: "连接超时",
  UND_ERR_CONNECT_TIMEOUT: "连接超时",
  ENETUNREACH: "网络不可达",
  EHOSTUNREACH: "主机不可达",
  ECONNREFUSED: "连接被拒绝",
  ECONNRESET: "连接被重置",
  ENOTFOUND: "找不到主机",
  EAI_AGAIN: "域名解析暂时失败",
};

function networkReason(error: unknown): string {
  // Node 会把同一主机多个地址的连接错误一起放进 AggregateError。
  if (error instanceof AggregateError && error.errors.length)
    return [...new Set(error.errors.map(networkReason))].join("、");
  const { name, cause, code, message } = (error ?? {}) as NodeJS.ErrnoException;
  if (name === "TimeoutError") return "请求超时";
  if (cause) return networkReason(cause);
  if (code === "UND_ERR_SOCKET" && message === "other side closed")
    return "连接被对方关闭";
  if (code && connectionErrors[code]) return connectionErrors[code];
  return (
    message || code || (typeof error === "string" ? error : "网络请求失败")
  );
}

/** 请求并读完响应正文。采集器和本站客户端共用同一套网络错误提示。 */
export async function fetchText(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
) {
  let response: Response | undefined;
  try {
    response = await fetcher(url, init);
    return {
      ok: response.ok,
      status: response.status,
      body: await response.text(),
    };
  } catch (error) {
    const { signal } = init;
    if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw error;
    const host = URL.parse(url)?.host;
    if (!host) throw error;
    const reason = networkReason(signal?.aborted ? signal.reason : error);
    // 已收到 HTTP 错误时，即使读正文中断也不重试。
    const Failure = response?.ok === false ? Error : RetryableNetworkError;
    throw new Failure(`连不上 ${host}：${reason}`, { cause: error });
  }
}

/**
 * 对外部数据库的礼貌请求：同时最多 concurrency 个请求（默认 1，即串行）、两次请求开始之间至少隔 interval 毫秒、单次超时、
 * 连接失败或超时最多重试两次，HTTP 错误直接报错。可选本地缓存，减少重复抓取
 *
 * hostLimits 给个别主机名单独限速（全局的 interval 照样适用）：发往它的两次请求开始至少隔 interval 毫秒，
 * 返回 429 时等 backoff 毫秒再试，算在同样的重试次数里
 */
export function createHttp({
  fetcher = fetch,
  interval = 1500,
  concurrency = 1,
  timeout = 60_000,
  userAgent = "nicokara-atlas-importer",
  cacheDir,
  hostLimits = {},
  sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  fetcher?: typeof fetch;
  interval?: number;
  concurrency?: number;
  timeout?: number;
  userAgent?: string;
  cacheDir?: string;
  hostLimits?: Record<string, { interval: number; backoff: number }>;
  sleep?: (ms: number) => Promise<unknown>;
} = {}): Http {
  let last = 0;
  let active = 0;
  const waiting: (() => void)[] = [];
  // 单独限速的主机下一次最早能开始的时间
  const nextStart = new Map<string, number>();
  // 排队拿到一个空位，再按间隔错开开始时间。缓存命中不占额度，网络重试也要限速
  async function slot(host: string) {
    if (active < concurrency) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    const start = Math.max(
      Date.now(),
      last + interval,
      nextStart.get(host) ?? 0,
    );
    const limit = hostLimits[host];
    if (limit) nextStart.set(host, start + limit.interval);
    last = start;
    if (start > Date.now()) await sleep(start - Date.now());
  }
  const release = () => {
    // 把名额直接交给队首，重试时重新排队。
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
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

  async function request(url: string, host: string, init: RequestInit) {
    const response = await fetchText(fetcher, url, {
      ...init,
      headers: { "User-Agent": userAgent, ...init.headers },
      signal: AbortSignal.timeout(timeout),
    });
    const { body } = response;
    if (/captcha|access denied|just a moment/i.test(body.slice(0, 2000)))
      throw new Error(`被拦截：${url} HTTP ${response.status}`);
    const limit = hostLimits[host];
    if (response.status === 429 && limit) {
      nextStart.set(
        host,
        Math.max(nextStart.get(host) ?? 0, Date.now() + limit.backoff),
      );
      throw new RetryableNetworkError(`${host} 限流 HTTP 429`);
    }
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
    const host = URL.parse(url)?.hostname ?? "";
    let body: string;
    for (let attempt = 1; ; attempt++) {
      await slot(host);
      try {
        body = await request(url, host, init);
        break;
      } catch (error) {
        if (!(error instanceof RetryableNetworkError) || attempt === 3)
          throw error;
      } finally {
        release();
      }
    }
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
