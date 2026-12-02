import { setTimeout as sleep } from "node:timers/promises";
import type { SourceAccess } from "./access-policy.js";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxAttempts = 3;

interface SourceRequest {
  url: string;
  origin: string;
  access: SourceAccess;
  policyProbe: boolean;
  cached: { etag: string | null } | null;
}

async function fetchOnce(request: SourceRequest): Promise<Response> {
  const headers: Record<string, string> = {
    "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)",
    Accept: "*/*",
  };
  if (request.cached?.etag) headers["If-None-Match"] = request.cached.etag;
  let target = request.url;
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

function retryDelay(response: Response, attempt: number): number | undefined {
  if (response.status !== 429 && response.status < 500) return;
  const retryAfter = response.headers.get("retry-after");
  if (!retryAfter) return 1000 * 2 ** attempt;
  return /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - Date.now();
}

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

// Reading the body can fail after fetch has resolved; keep consumption inside
// the same attempt. Invalid JSON and an explicitly refused HTTP response are final.
export async function requestSource<T>(
  request: SourceRequest,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await request.access.waitForStart(request.origin);
    try {
      const response = await fetchOnce(request);
      if (response.ok || (response.status === 304 && request.cached))
        return await consume(response);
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
