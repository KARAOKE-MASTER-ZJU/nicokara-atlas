import Fastify, { LogController } from "fastify";
import { decodePayload, requestLimits } from "@atlas/shared/node/request-body";
import type { Pool } from "pg";
import type { KtvClient } from "@/modules/ktv/client.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { registerApi } from "./api.js";
import { sendAsset } from "./assets.js";
import { corsPreflight, setApiCors } from "./cors.js";
import { logFault } from "./logging.js";
import { sendError } from "./response.js";
import { registerBilibili } from "./routes/bilibili.js";

/** 装配 Fastify 应用并返回实例，监听端口由 main 负责。已知 API 路径遇到不支持的方法会返回 405，其余请求交给静态文件处理。 */
export function createHttpApp(
  pool: Pool,
  {
    readOnly = false,
    allowedOrigins = [],
    ktv,
    logger = true,
    assetDirectory = resolveRuntimePaths().webDirectory,
  }: {
    readOnly?: boolean;
    allowedOrigins?: string[];
    ktv?: KtvClient;
    logger?: boolean;
    assetDirectory?: string;
  } = {},
) {
  const app = Fastify({
    logger: logger
      ? {
          level: "info",
          redact: { paths: ["req", "res", "err"], remove: true },
        }
      : false,
    logController: new LogController({ disableRequestLogging: true }),
    requestIdHeader: false,
    requestTimeout: 30000,
    bodyLimit: requestLimits.decoded,
    exposeHeadRoutes: false,
    ajv: {
      customOptions: {
        coerceTypes: false,
        removeAdditional: false,
        useDefaults: false,
      },
    },
  });
  app.server.headersTimeout = 15000;
  app.addHook("preParsing", async (request, reply, payload) => {
    if (request.method === "GET" || request.method === "HEAD") return payload;
    const decoded = decodePayload(payload, request.headers["content-encoding"]);
    // 请求体读完时，gzip 可能还在输出解压数据。等响应连接关闭才销毁解压流。
    reply.raw.once("close", () => decoded.destroy());
    return decoded;
  });
  app.setErrorHandler((error, _request, reply) =>
    sendError(reply, error, (cause) =>
      logFault(app.log, "HTTP request failed", cause),
    ),
  );

  const methods = registerApi(app, { pool, readOnly, ktv }, allowedOrigins);
  const publicMethods = registerBilibili(app, allowedOrigins);
  app.setNotFoundHandler(async (request, reply) => {
    if (
      request.method === "OPTIONS" &&
      corsPreflight(request, reply, allowedOrigins)
    )
      return;
    const url = request.url.split("?", 1)[0];
    const supported = methods.get(url);
    if (supported) {
      reply.header("Cache-Control", "no-store");
      setApiCors(request, reply, allowedOrigins);
      if (request.method === "OPTIONS")
        return reply.code(403).send({ message: "不支持跨站请求" });
      return reply
        .code(405)
        .header("Allow", [...supported].join(", "))
        .send({ message: "Method not allowed" });
    }
    const publicAllowed = publicMethods.get(url);
    if (publicAllowed)
      return reply
        .code(405)
        .headers({ "Cache-Control": "no-store", Allow: publicAllowed })
        .send({ message: "Method not allowed" });
    return sendAsset(assetDirectory, request, reply);
  });
  return app;
}
