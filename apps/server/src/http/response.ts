import type { FastifyReply } from "fastify";
import { bodyError } from "@atlas/shared/node/request-body";

interface Failure {
  status?: number;
  statusCode?: number;
  message?: string;
  code?: string;
  conflicts?: unknown;
}

export const badRequest = (message: string) =>
  Object.assign(Error(message), { status: 400 });

export function sendError(
  reply: FastifyReply,
  cause: unknown,
  report: (error: unknown) => void,
) {
  if (reply.raw.destroyed) return;
  const error = (bodyError(cause) ?? {}) as Failure;
  let status = error.status;
  let message = error.message;
  let code = status ? error.code : undefined;
  if (
    !status &&
    typeof error.code === "string" &&
    error.code.startsWith("FST_ERR_CTP_")
  ) {
    status = 400;
    message =
      error.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
        ? "请求必须使用 application/json"
        : "请求必须是 JSON";
  } else if (!status && error.statusCode && error.statusCode < 500) {
    status = error.statusCode;
  }
  if (!status || status >= 500) {
    if (!status) message = "服务器暂时无法处理请求";
    if (!status) code = undefined;
    report(cause);
  }
  return reply
    .header("Cache-Control", "no-store")
    .code(status || 500)
    .send({
      message,
      code,
      conflicts: status === 409 ? error.conflicts : undefined,
    });
}
