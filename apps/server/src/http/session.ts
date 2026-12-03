import type { IncomingHttpHeaders } from "node:http";
import type { FastifyReply } from "fastify";
import type { UserSessionResponse } from "@/modules/accounts/model.js";

const cookieName = "__Host-atlas_session=";
/** 从请求中取会话令牌。命令行客户端可传 Authorization，浏览器通常带会话 Cookie，两者都有时优先使用前者。 */
export function readToken({ authorization, cookie }: IncomingHttpHeaders) {
  const cookieToken =
    cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookieName))
      ?.slice(cookieName.length) || "";
  return authorization?.replace(/^Bearer /, "") || cookieToken;
}

export const sessionCookie = (value: string) =>
  cookieName +
  value +
  "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
  (value ? 2592000 : 0);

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
