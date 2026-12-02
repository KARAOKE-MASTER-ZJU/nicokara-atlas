import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export async function sendAsset(
  root: string,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  reply.header("Cache-Control", "no-store");
  if (request.method !== "GET" && request.method !== "HEAD")
    return reply.code(405).send({ message: "Method not allowed" });
  const pathname = decodeURIComponent(request.url.split("?", 1)[0]);
  let target = path.resolve(root, "." + pathname);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    return reply.code(403).send({ message: "Forbidden" });
  try {
    if ((await stat(target)).isDirectory())
      target = path.join(target, "index.html");
    const data = request.method === "HEAD" ? undefined : await readFile(target);
    return reply
      .type(types[path.extname(target)] || "application/octet-stream")
      .send(data);
  } catch {
    return reply.code(404).send({ message: "Not found" });
  }
}
