import type { FastifyBaseLogger } from "fastify";

/** 为故障日志提取错误类别和可识别的错误码。PostgreSQL 的原始错误可能带上整行曲库数据，因此省略错误正文和堆栈。 */
function faultFields(cause: unknown) {
  const { code, name } =
    cause && typeof cause === "object"
      ? (cause as { code?: unknown; name?: unknown })
      : {};
  const knownCode =
    typeof code === "string" &&
    code.length <= 64 &&
    /^(?:[0-9A-Z]{5}|(?:ERR|FST_ERR)_[A-Z_0-9]+|REQUEST_TOO_LARGE|ECONNREFUSED|ECONNRESET|EADDRINUSE)$/.test(
      code,
    );
  return {
    kind:
      typeof name === "string" &&
      [
        "TypeError",
        "SyntaxError",
        "URIError",
        "AbortError",
        "TimeoutError",
      ].includes(name)
        ? name
        : "Error",
    ...(knownCode ? { code } : {}),
  };
}

export function logFault(
  logger: FastifyBaseLogger,
  message: string,
  cause: unknown,
) {
  logger.error(faultFields(cause), message);
}
