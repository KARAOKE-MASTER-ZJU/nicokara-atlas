import type { BilibiliResult } from "./model.js";
/** 读取器抛出的错误保留这一错误码，包括在本地暂停期拦下的请求。 */
export function isBilibiliRejection(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "BILIBILI_REQUEST_REJECTED"
  );
}

export function jsonResult<T>(
  body: T,
  status = 200,
  headers: Record<string, string> = {},
): BilibiliResult<T> {
  return {
    body,
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      ...headers,
    },
  };
}

export function toResponse({
  body,
  status,
  headers,
}: BilibiliResult<unknown>): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers,
  });
}
