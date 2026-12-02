import type { IncomingHttpHeaders } from "node:http";
import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { KtvClient } from "../domains/ktv/client.js";
import { resolveActor } from "../domains/accounts/service.js";
import { readToken } from "./session.js";
import type { createRateLimit } from "./rate-limit.js";

export interface ApiOptions {
  pool: Pool;
  readOnly: boolean;
  ktv?: KtvClient;
  rateLimit: ReturnType<typeof createRateLimit>;
}

export type JsonRoute = { Body: Record<string, unknown> };
export type QueryRoute = {
  Querystring: Record<string, string | string[] | undefined>;
};

export function queryValue(query: QueryRoute["Querystring"], key: string) {
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}

export function requestOrigin(headers: IncomingHttpHeaders) {
  return new URL(
    `${headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${headers.host || "127.0.0.1"}`,
  ).origin;
}

export function account(pool: Pool, request: FastifyRequest) {
  return resolveActor(pool, readToken(request.headers));
}
