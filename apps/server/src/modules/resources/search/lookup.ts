import { abortableSleep } from "@atlas/bilibili";
import type { SearchIo, SearchQuery, SearchResult } from "@atlas/bilibili";
import { searchBilibili } from "@/infra/bilibili/runtime.js";
import type { JobFailure } from "@/modules/resources/queue/model.js";

// 单首歌曲搜索失败时的最大尝试次数
export const RESOURCE_SEARCH_MAX_ATTEMPTS = 3;

/**
 * 调用 B 站搜索接口并在遇到可重试错误或分 P 目录不完整时自动退避重试
 * @param input 搜索关键词与中止信号
 * @param context 搜索 I/O 上下文（不含缓存实现）
 * @param options 可选等待函数（便于测试替换）
 * @returns 完整的搜索结果
 */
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
      // 若部分视频目录拉取失败，先暂存已拿到的部分结果，重跑耗尽后可将其落库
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
      // 线性退避等待后重试，期间响应任务暂停/取消信号
      await wait(attempt * 5000, input.signal);
    }
  }
}
