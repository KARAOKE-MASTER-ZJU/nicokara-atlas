import type { IncomingHttpHeaders } from "node:http";
import type { FastifyReply } from "fastify";
import type { UserSessionResponse } from "@/modules/accounts/model.js";

// 使用 __Host- 前缀锁定安全属性（必须 Secure、Path=/ 且无 Domain）
const cookieName = "__Host-atlas_session=";

/**
 * 从请求头提取会话令牌，同时支持 Bearer Token 与会话 Cookie（两者并存时优先前者）
 * @param headers HTTP 请求头
 * @returns 提取到的令牌字符串，未携带时返回空字符串
 */
export function readToken({ authorization, cookie }: IncomingHttpHeaders) {
  const cookieToken =
    cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookieName))
      ?.slice(cookieName.length) || "";
  return authorization?.replace(/^Bearer /, "") || cookieToken;
}

/**
 * 构造会话 Set-Cookie 头字符串（传空值时立即过期以清除 Cookie）
 * @param value 会话令牌值，传空字符串表示登出清 Cookie
 * @returns 完整的 Set-Cookie 头值
 */
export const sessionCookie = (value: string) =>
  cookieName +
  value +
  "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
  (value ? 2592000 : 0); // 有效期 30 天（2592000 秒）

/**
 * 写入会话 Cookie 并返回登录会话 JSON 响应
 * @param reply Fastify 响应对象
 * @param session 登录会话响应体
 * @param status HTTP 状态码，默认 200
 * @returns Fastify 响应结果
 */
export function sendSession(
  reply: FastifyReply,
  session: UserSessionResponse,
  status = 200,
) {
  return reply
    .code(status)
    .header("Set-Cookie", sessionCookie(session.access_token))
    .send(session);
}
