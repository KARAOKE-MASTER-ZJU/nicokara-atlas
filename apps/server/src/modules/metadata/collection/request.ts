import { setTimeout as sleep } from "node:timers/promises";
import type { SourceAccess } from "./access-policy.js";

// 需要手工校验同源与 robots 策略的重定向状态码
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
// 单次请求的最大尝试次数（含首次）
const maxAttempts = 3;

interface SourceRequest {
  url: string;
  origin: string;
  access: SourceAccess;
  policyProbe: boolean;
  cached: { etag: string | null } | null;
}

/**
 * 发起单次 HTTP 请求并手工跟踪最多 3 次同源重定向
 * @param request 请求上下文（含 ETag 与访问策略）
 * @returns 最终的 Fetch Response 对象
 */
async function fetchOnce(request: SourceRequest): Promise<Response> {
  const headers: Record<string, string> = {
    "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)",
    Accept: "*/*",
  };
  if (request.cached?.etag) headers["If-None-Match"] = request.cached.etag;
  let target = request.url;
  // 手动处理重定向，禁止跨域跳转并逐跳检查 robots.txt
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(target, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    if (!redirectStatuses.has(response.status)) return response;
    const next = new URL(String(response.headers.get("location")), target);
    if (next.origin !== request.origin || redirects === 3)
      throw new Error("Unapproved redirect: " + next.href);
    if (
      !request.policyProbe &&
      !request.access.policies.get(request.origin)?.allowed(next.href)
    ) {
      throw new Error("Redirect disallowed by robots.txt");
    }
    target = next.href;
  }
}

/**
 * 根据响应状态码与 Retry-After 头计算重试等待时间
 * @param response HTTP 响应对象
 * @param attempt 当前重试次数（从 0 开始）
 * @returns 等待毫秒数；不可重试的状态码返回 undefined
 */
function retryDelay(response: Response, attempt: number): number | undefined {
  if (response.status !== 429 && response.status < 500) return;
  const retryAfter = response.headers.get("retry-after");
  if (!retryAfter) return 1000 * 2 ** attempt;
  return /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - Date.now();
}

/**
 * 包装请求异常，附加请求 URL 与底层错误码以便排查
 * @param cause 原始异常
 * @param url 请求 URL
 * @returns 附带 url 信息的 Error 对象
 */
function sourceError(
  cause: unknown,
  url: string,
): Error & { status?: number; url?: string } {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const issue: Error & { status?: number; url?: string } = error;
  issue.url ||= url;
  const detail = error.cause;
  if (detail && typeof detail === "object" && "code" in detail && detail.code) {
    issue.message += " (" + String(detail.code) + ")";
  }
  return issue;
}

/**
 * 执行带限流与指数退避重试的来源请求，并在同一次尝试内消费响应体
 * @param request 请求上下文
 * @param consume 消费响应体的异步回调
 * @returns consume 的解析结果
 */
export async function requestSource<T>(
  request: SourceRequest,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // 遵守全局限流槽位后再发起请求
    await request.access.waitForStart(request.origin);
    try {
      const response = await fetchOnce(request);
      if (response.ok || (response.status === 304 && request.cached))
        return await consume(response);
      // 429 或 5xx 且等待时间不超过 60 秒时允许重试
      const wait = retryDelay(response, attempt);
      if (attempt + 1 < maxAttempts && wait !== undefined && wait <= 60000) {
        await sleep(Math.max(1000, wait));
        continue;
      }
      const explanation =
        response.status === 403 ? " access challenge/forbidden" : "";
      throw Object.assign(new Error("HTTP " + response.status + explanation), {
        status: response.status,
        url: request.url,
      });
    } catch (cause) {
      // 明确的 HTTP 错误、JSON 语法错误或耗尽重试次数时直接抛出，其余网络中断按指数退避重试
      const error = sourceError(cause, request.url);
      if (
        error.status ||
        error instanceof SyntaxError ||
        attempt + 1 === maxAttempts
      )
        throw error;
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw new Error("Source request exhausted retry budget");
}
