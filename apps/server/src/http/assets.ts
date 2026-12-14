import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

// 静态资源扩展名到 Content-Type 的映射表
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function statIfPresent(file: string) {
  try {
    return await stat(file);
  } catch (cause) {
    const { code } = cause as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw cause;
  }
}

/**
 * 从指定根目录安全读取并返回前端静态文件
 * @param root 静态资源根目录
 * @param request Fastify 请求对象
 * @param reply Fastify 响应对象
 * @returns 静态文件内容或 403/404/405 响应
 */
export async function sendAsset(
  root: string,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  reply.header("Cache-Control", "no-store");
  const pathname = decodeURIComponent(request.url.split("?", 1)[0]);
  // 没注册的接口不当成静态文件找，免得前端只看到一句 Not found
  if (pathname.startsWith("/api/"))
    return reply
      .code(404)
      .send({ message: "服务端没有这个接口，可能还没更新到最新版本" });
  if (request.method !== "GET" && request.method !== "HEAD")
    return reply.code(405).send({ message: "Method not allowed" });
  let target = path.resolve(root, "." + pathname);
  // 校验解析后的路径仍在根目录内，防止目录穿越攻击
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    return reply.code(403).send({ message: "Forbidden" });
  try {
    // 请求目录时默认回退到该目录下的 index.html
    let info = await statIfPresent(target);
    if (info?.isDirectory()) {
      target = path.join(target, "index.html");
      info = await statIfPresent(target);
    }
    if (!info && !path.extname(pathname)) {
      target = path.join(root, "index.html");
      info = await stat(target);
    }
    if (!info?.isFile()) return reply.code(404).send({ message: "Not found" });

    const data = request.method === "HEAD" ? undefined : await readFile(target);
    const file = path.relative(root, target);
    let cacheControl = "no-cache";
    if (file === path.join("src", "runtime-config.json"))
      cacheControl = "no-store";
    else if (file.startsWith(`assets${path.sep}`))
      cacheControl = "max-age=2592000";
    return reply
      .header("Cache-Control", cacheControl)
      .type(types[path.extname(target)] || "application/octet-stream")
      .send(data);
  } catch {
    return reply.code(404).send({ message: "Not found" });
  }
}
