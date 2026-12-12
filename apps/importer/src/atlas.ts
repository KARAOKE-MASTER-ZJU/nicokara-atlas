import { fetchText } from "./http.ts";
import type { Catalog, Progress } from "./model.ts";

/** 本站分给导入程序的任务（POST /api/workers/jobs/claim） */
export interface Job {
  id: string;
  kind: string;
  label: string;
  params: Record<string, unknown>;
}

/**
 * 调本站接口：Authorization: Bearer <API Key>。一个 Key 就是一个导入程序，本站按 Key 认人；
 * 导入程序主动连本站，本站从不连它
 */
export function createAtlas({
  url,
  key,
  fetcher = fetch,
}: {
  url: string;
  key: string;
  fetcher?: typeof fetch;
}) {
  const base = url.replace(/\/+$/, "") + "/api";
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    timeout = 60_000,
    signal?: AbortSignal,
  ): Promise<T | null> {
    const response = await fetchText(fetcher, base + path, {
      method,
      headers: {
        Authorization: "Bearer " + key,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout),
    });
    if (response.status === 204) return null;
    let data: { message?: string };
    try {
      data = JSON.parse(response.body);
    } catch {
      data = {};
    }
    if (!response.ok)
      throw Object.assign(
        new Error(data.message || "本站返回 HTTP " + response.status),
        { status: response.status },
      );
    return data as T;
  }
  return {
    heartbeat: (version: string, capabilities: string[]) =>
      call("POST", "/workers/heartbeat", { version, capabilities }),
    /** 长轮询领任务；没有任务返回 null */
    claim: (wait: number, signal?: AbortSignal) =>
      call<Job>(
        "POST",
        "/workers/jobs/claim",
        { wait },
        (wait + 15) * 1000,
        signal,
      ),
    progress: (id: string, progress: Progress) =>
      call("PATCH", "/workers/jobs/" + id, { progress }),
    finish: (
      id: string,
      outcome:
        | { status: "done"; progress?: Progress; result?: unknown }
        | { status: "failed"; error: string; progress?: Progress },
    ) => call("PATCH", "/workers/jobs/" + id, outcome),
    known: async (prefix: string) =>
      new Set(
        (
          await call<{ refs: string[] }>(
            "GET",
            "/import/known?prefix=" + encodeURIComponent(prefix),
          )
        )?.refs ?? [],
      ),
    submitCatalog: (catalog: Catalog, jobId?: string) =>
      call<{ id: string; status: string; total: number; newSongs: number }>(
        "POST",
        "/import/catalogs",
        { ...catalog, jobId },
        300_000,
      ),
  };
}
export type Atlas = ReturnType<typeof createAtlas>;
