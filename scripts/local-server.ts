import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localPort, localUpstream } from "./dev/local-config.ts";
import { buildSharedPackages } from "./dev/build-packages.ts";

buildSharedPackages();
const { localRouteError, localRoutes, sendLocalResponse } =
  await import("./dev/local-routes.ts");

const root = fileURLToPath(new URL("../dist/", import.meta.url));
const route = localRoutes({ upstream: localUpstream, serving: "build" });
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

async function staticAsset(incoming: IncomingMessage) {
  if (!["GET", "HEAD"].includes(incoming.method!))
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const pathname = decodeURIComponent(
    new URL(incoming.url!, "http://127.0.0.1").pathname,
  );
  let target = path.resolve(root, "." + pathname);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    return new Response("Forbidden", { status: 403 });
  try {
    if ((await stat(target)).isDirectory())
      target = path.join(target, "index.html");
    return new Response(
      incoming.method === "HEAD" ? null : await readFile(target),
      {
        headers: {
          "Content-Type":
            types[path.extname(target)] || "application/octet-stream",
          "Cache-Control": "no-store",
        },
      },
    );
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

const server = http.createServer(async (incoming, outgoing) => {
  const head = incoming.method === "HEAD";
  try {
    await sendLocalResponse(
      (await route(incoming)) ?? (await staticAsset(incoming)),
      outgoing,
      head,
    );
  } catch (error) {
    await sendLocalResponse(localRouteError(error), outgoing, head);
  }
});
server.listen(localPort, "127.0.0.1", () => {
  const { port } = server.address() as AddressInfo;
  console.log(
    "NICOKARA ATLAS ready: http://127.0.0.1:" +
      port +
      " (" +
      (localUpstream ? "explicit API proxy" : "isolated local mode") +
      ")",
  );
});
