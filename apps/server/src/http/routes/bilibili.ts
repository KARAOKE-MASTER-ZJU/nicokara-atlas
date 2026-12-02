import type { FastifyInstance, FastifyReply } from "fastify";
import { searchCacheKey, searchPreflightHeaders } from "@atlas/bilibili";
import type { BilibiliResult } from "@atlas/bilibili";
import {
  bilibili,
  searchBilibili,
} from "../../domains/resources/search-runtime.js";
import { corsPreflight } from "../cors.js";
import { logFault } from "../logging.js";
import { queryValue, requestOrigin } from "../request.js";
import type { QueryRoute } from "../request.js";

const searchPath = "/api/bilibili-search";
const collectionPath = "/api/bilibili-collection";
const sourcePath = "/api/bilibili-source";
const send = (
  reply: FastifyReply,
  { status, headers, body }: BilibiliResult<unknown>,
) => reply.code(status).headers(headers).send(body);

export function registerBilibili(
  app: FastifyInstance,
  allowedOrigins: string[],
) {
  app.register(async (routes) => {
    routes.get<QueryRoute>(searchPath, async (request, reply) =>
      send(
        reply,
        await searchBilibili(
          {
            keyword: queryValue(request.query, "keyword"),
            refresh: queryValue(request.query, "refresh") === "1",
            cacheKey: searchCacheKey(
              new URL(request.url, requestOrigin(request.headers)),
            ),
            signal: request.signal,
          },
          {
            waitUntil(promise) {
              promise.catch((error) =>
                logFault(app.log, "Bilibili cache write failed", error),
              );
            },
          },
        ),
      ),
    );
    routes.get<QueryRoute>(collectionPath, async ({ query, signal }, reply) =>
      send(
        reply,
        await bilibili.readCollection({
          url: queryValue(query, "url"),
          bulk: queryValue(query, "bulk") === "1",
          manual: queryValue(query, "manual") === "1",
          signal,
        }),
      ),
    );
    routes.get<QueryRoute>(sourcePath, async ({ query, signal }, reply) =>
      send(
        reply,
        await bilibili.readSourcePage({
          kind: queryValue(query, "kind"),
          input: queryValue(query, "input"),
          page: queryValue(query, "page"),
          after: queryValue(query, "after"),
          metadata: queryValue(query, "metadata") === "1",
          signal,
        }),
      ),
    );
    routes.options(searchPath, async (request, reply) => {
      if (!corsPreflight(request, reply, allowedOrigins))
        return reply.code(204).headers(searchPreflightHeaders).send();
    });
  });
  return new Map([
    [searchPath, "GET, OPTIONS"],
    [collectionPath, "GET"],
    [sourcePath, "GET"],
  ]);
}
