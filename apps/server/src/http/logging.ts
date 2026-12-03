import type { FastifyBaseLogger } from "fastify";

/**
 * 提取脱敏后的故障字段（仅保留错误类别与白名单错误码，省略原始错误消息与堆栈，避免泄露数据库行内容）
 * @param cause 原始异常对象
 * @returns 脱敏后的结构化日志字段
 */
function faultFields(cause: unknown) {
  const { code, name } =
    cause && typeof cause === "object"
      ? (cause as { code?: unknown; name?: unknown })
      : {};
  // 仅放行 PostgreSQL SQLSTATE、Node/Fastify 常见系统错误码，防止自定义错误码带入敏感信息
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

/**
 * 以脱敏格式记录服务端故障日志
 * @param logger Fastify 日志记录器
 * @param message 故障摘要信息
 * @param cause 原始异常对象
 */
export function logFault(
  logger: FastifyBaseLogger,
  message: string,
  cause: unknown,
) {
  logger.error(faultFields(cause), message);
}
