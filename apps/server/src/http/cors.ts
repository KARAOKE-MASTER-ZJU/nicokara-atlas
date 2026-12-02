import type { FastifyReply, FastifyRequest } from "fastify";
import { requestOrigin } from "./request.js";

export function assertWriteOrigin(
  request: FastifyRequest,
  allowedOrigins: string[],
) {
  const origin = request.headers.origin;
  if (
    origin &&
    origin !== requestOrigin(request.headers) &&
    !allowedOrigins.includes(origin)
  )
    throw Object.assign(Error("不允许跨站修改"), { status: 403 });
}

export function setApiCors(
  request: FastifyRequest,
  reply: FastifyReply,
  allowedOrigins: string[],
) {
  const origin = request.headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) return false;
  reply.headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  });
  return true;
}

export function corsPreflight(
  request: FastifyRequest,
  reply: FastifyReply,
  allowedOrigins: string[],
) {
  if (!setApiCors(request, reply, allowedOrigins)) return false;
  reply
    .headers({
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, Authorization, Content-Encoding",
    })
    .code(204)
    .send();
  return true;
}
