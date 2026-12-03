import { abortableSleep } from "@atlas/bilibili";
import type { SearchIo, SearchQuery, SearchResult } from "@atlas/bilibili";
import { searchBilibili } from "@/infra/bilibili/runtime.js";
import type { JobFailure } from "@/modules/resources/queue/model.js";

export const RESOURCE_SEARCH_MAX_ATTEMPTS = 3;

export async function searchResources(
  input: SearchQuery & { signal: AbortSignal },
  context: Omit<SearchIo, "cache">,
  { wait = abortableSleep } = {},
) {
  let partialResult: SearchResult | undefined;
  for (let attempt = 1; ; attempt++) {
    input.signal.throwIfAborted();
    try {
      const { status, body: result } = await searchBilibili(input, context);
      input.signal.throwIfAborted();
      if (status !== 200 || !result.success)
        throw Object.assign(new Error(result.message || "搜索失败"), {
          retryable: status >= 500 || status === 429 || !!result.searchRejected,
        });
      if (result.incomplete) {
        partialResult = result;
        throw Object.assign(new Error("部分视频目录获取失败，将重试当前歌曲"), {
          retryable: true,
        });
      }
      return result;
    } catch (cause) {
      const error = cause as JobFailure;
      input.signal.throwIfAborted();
      error.attempts = attempt;
      if (partialResult) error.partialResult = partialResult;
      if (error.retryable === false || attempt === RESOURCE_SEARCH_MAX_ATTEMPTS)
        throw error;
      await wait(attempt * 5000, input.signal);
    }
  }
}
