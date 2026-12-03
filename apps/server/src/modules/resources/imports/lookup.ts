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

type ImportLookup =
  | { type: "source"; input: SourceQuery }
  | { type: "collection"; input: CollectionQuery };

type ImportResult<T extends ImportLookup> = T extends { type: "source" }
  ? SourceResult
  : CollectionResult;

function readImportSource(
  query: ImportLookup,
  signal: AbortSignal,
): Promise<BilibiliResult<SourceResult | CollectionResult>> {
  return query.type === "source"
    ? bilibili.readSourcePage({ ...query.input, signal })
    : bilibili.readCollection({ ...query.input, signal });
}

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
      await wait(attempt * 5000, signal);
    }
  }
}
