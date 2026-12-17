import type { FastifyReply } from "fastify";
import { bodyError } from "@atlas/shared/node/request-body";

// 可识别的 HTTP 异常对象结构
interface Failure {
  status?: number;
  statusCode?: number;
  message?: string;
  stack?: string;
  code?: string;
  conflicts?: unknown;
  // 批量提交里出错的那一项（从 0 开始）
  index?: number;
}

/**
 * 构造带有 400 状态码的参数错误对象
 * @param message 返回给客户端的错误提示
 * @returns 附带 status=400 的 Error 实例
 */
export const badRequest = (message: string) =>
  Object.assign(Error(message), { status: 400 });

/**
 * 将未知异常转换为统一的 JSON 错误响应，并对 5xx 或未归类异常触发故障上报
 * @param reply Fastify 响应对象
 * @param cause 捕获到的原始异常
 * @returns Fastify 响应结果；若底层连接已销毁则直接返回
 */
export function sendError(reply: FastifyReply, cause: unknown) {
  if (reply.raw.destroyed) return;
  // 先标准化请求体解析与体积超限错误
  const error = (bodyError(cause) ?? {}) as Failure;
  let status = error.status;
  let message = error.message;
  let code = status ? error.code : undefined;
  // 将 Fastify 内容类型解析错误统一映射为中文 400 提示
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
  // 未显式指定状态码或属于 5xx 的异常视为服务端故障，隐藏内部细节并上报
  if (!status || status >= 500) {
    // 只取路由模板和故障字段，异常对象可能还挂着请求头、请求体或数据库行。
    reply.log.error(
      {
        method: reply.request.method,
        route: reply.request.routeOptions.url,
        statusCode: status || 500,
        error: {
          message:
            typeof error.message === "string" ? error.message : undefined,
          code:
            typeof error.code === "string" || typeof error.code === "number"
              ? error.code
              : undefined,
          stack: typeof error.stack === "string" ? error.stack : undefined,
        },
      },
      "HTTP request failed",
    );
    if (!status || status === 500) {
      message = "服务器暂时无法处理请求";
      code = undefined;
    }
  }
  return reply
    .header("Cache-Control", "no-store")
    .code(status || 500)
    .send({
      message,
      code,
      // 仅在 409 冲突响应中附带冲突详情
      conflicts: status === 409 ? error.conflicts : undefined,
      index:
        status && status < 500 && typeof error.index === "number"
          ? error.index
          : undefined,
    });
}
