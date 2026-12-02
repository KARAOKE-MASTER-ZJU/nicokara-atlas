import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import { gzipSync } from "node:zlib";
import { createBilibiliClient, createSearchCache } from "@atlas/bilibili";
import { readRequestBody } from "@atlas/shared/node/request-body";
import { proxyLocalApi } from "./local-api-proxy.ts";
import { publicRuntimeConfigPath, runtimeConfig } from "./runtime-config.ts";

const searchRoutes = new Set([
  "/api/bilibili-search",
  "/api/bilibili-collection",
  "/api/bilibili-source",
]);
const noStore = { "Cache-Control": "no-store" };
const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const bilibili = createBilibiliClient();

export function localRoutes({
  upstream,
  serving,
}: {
  upstream: string;
  serving: "dev" | "build";
}) {
  const runtime = runtimeConfig(upstream ? "ecs" : "isolated");
  const cache = createSearchCache({ pruneExpired: true });

  return async function route(incoming: IncomingMessage) {
    const url = new URL(
      incoming.url!,
      "http://" + (incoming.headers.host || "127.0.0.1"),
    );
    if (!allowedHosts.has(url.hostname))
      return new Response("Invalid host", { status: 403 });
    if (url.pathname === publicRuntimeConfigPath) {
      if (!["GET", "HEAD"].includes(incoming.method!))
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD", ...noStore },
        });
      return Response.json(runtime, { headers: noStore });
    }
    if (url.pathname === "/api/health")
      return Response.json(
        {
          service: "nicokara-atlas",
          success: true,
          frontend: "vue",
          serving,
          localMode: upstream ? "proxy" : "isolated",
          apiOrigin: upstream,
        },
        { headers: noStore },
      );
    if (!url.pathname.startsWith("/api/")) return;
    const headers = new Headers(incoming.headers as Record<string, string>),
      raw = await readRequestBody(incoming);
    headers.delete("content-encoding");
    headers.delete("content-length");
    // Large library writes must fit the upstream gateway's request limit.
    const body = raw.length > 1024 * 1024 ? gzipSync(raw) : raw;
    if (body !== raw) headers.set("Content-Encoding", "gzip");
    const request = new Request(url, {
      method: incoming.method,
      headers,
      ...(!["GET", "HEAD"].includes(incoming.method!) ? { body } : {}),
    });
    if (
      !upstream &&
      searchRoutes.has(url.pathname) &&
      ["GET", "OPTIONS"].includes(incoming.method!)
    ) {
      return (
        (await bilibili.fetch(request, {
          cache,
          waitUntil(promise) {
            promise.catch(console.error);
          },
        })) || new Response("Not found", { status: 404 })
      );
    }
    return proxyLocalApi(request, { upstream });
  };
}

export async function sendLocalResponse(
  response: Response,
  outgoing: ServerResponse,
  head = false,
) {
  const headers: OutgoingHttpHeaders = Object.fromEntries(response.headers),
    cookies = response.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  const body = head ? undefined : Buffer.from(await response.arrayBuffer());
  outgoing.writeHead(response.status, headers);
  outgoing.end(body);
}

export function localRouteError(cause: unknown) {
  const error = cause as Error & { code?: string; status?: number };
  console.error(error.code || error.name);
  return Response.json(
    {
      message: error.status ? error.message : "本地代理暂时无法连接服务器",
      code: error.code,
    },
    { status: error.status || 502, headers: noStore },
  );
}
