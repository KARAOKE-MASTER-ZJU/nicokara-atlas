import { abortableSleep } from "@atlas/bilibili";
import type {
  BilibiliResult,
  CollectionQuery,
  CollectionResult,
  SourceQuery,
  SourceResult,
} from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
import type { JobFailure } from "@/modules/resources/queue/model.js";

// 导入上游请求参数：分页来源列表查询或单视频详情/合集查询
type ImportLookup =
  | { type: "source"; input: SourceQuery }
  | { type: "collection"; input: CollectionQuery };

// 按查询类型推导对应的 B 站返回结果结构
type ImportResult<T extends ImportLookup> = T extends { type: "source" }
  ? SourceResult
  : CollectionResult;

/**
 * 按查询类型分发到对应的 B 站来源分页或单视频详情读取接口
 * @param query 来源分页或视频详情查询参数
 * @param signal 用于中止在途请求的中止信号
 * @returns B 站上游响应结果
 */
function readImportSource(
  query: ImportLookup,
  signal: AbortSignal,
): Promise<BilibiliResult<SourceResult | CollectionResult>> {
  return query.type === "source"
    ? bilibili.readSourcePage({ ...query.input, signal })
    : bilibili.readCollection({ ...query.input, signal });
}

/**
 * 执行导入相关的上游读取请求，对可重试错误最多尝试 3 次并按次线性退避
 * @param query 来源分页或视频详情查询参数
 * @param signal 用于响应暂停/取消的中止信号
 * @param options 可选的等待函数与查询实现（便于测试注入）
 * @returns 成功返回的上游响应体
 */
export async function readImportRequest<T extends ImportLookup>(
  query: T,
  signal: AbortSignal,
  { wait = abortableSleep, lookup = readImportSource } = {},
): Promise<ImportResult<T>> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      const { status, body } = await lookup(query, signal);
      signal.throwIfAborted();
      if (status !== 200)
        throw Object.assign(Error(body.message || "读取失败"), {
          retryable: body.retryable ?? (status >= 500 || status === 429),
          code: body.code,
          upstreamCode: body.upstreamCode,
          httpStatus: body.httpStatus,
          stage: body.stage,
        });
      return body as ImportResult<T>;
    } catch (cause) {
      const error = cause as JobFailure;
      signal.throwIfAborted();
      error.attempts = attempt;
      if (attempt === 3 || error.retryable === false) throw error;
      // 线性退避等待后再试，等待期间可被暂停/取消中断
      await wait(attempt * 5000, signal);
    }
  }
}
