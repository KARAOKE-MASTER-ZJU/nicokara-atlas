import type { FastifyBaseLogger } from "fastify";

// Never attach requests, responses, error messages or stacks. PostgreSQL
// diagnostics can quote a failed record, including entire JSON documents.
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
