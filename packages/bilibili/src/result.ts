import type { BilibiliResult } from "./model.js";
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
