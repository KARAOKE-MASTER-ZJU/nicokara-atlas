import Fastify, { LogController } from "fastify";
import { decodePayload, requestLimits } from "@atlas/shared/node/request-body";
import { readUserCard as readPublicUserCard } from "@atlas/bilibili";
import { bilibili } from "@/infra/bilibili/runtime.js";
import {
  configuredBilibiliMinLevel,
  type UserCardReader,
} from "@/modules/accounts/bilibili-bindings.js";
import type { Pool } from "pg";
import type { KtvClient } from "@/modules/ktv/client.js";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { registerApi } from "./api.js";
import { sendAsset } from "./assets.js";
import { corsPreflight, setApiCors } from "./cors.js";
import { logFault } from "./logging.js";
import { sendError } from "./response.js";
import { registerBilibili } from "./routes/bilibili.js";
import { bilibiliReaders } from "@/modules/submissions/readers.js";
import type { SubmissionReaders } from "@/modules/submissions/service.js";

/**
 * 创建并装配 Fastify HTTP 应用实例，监听端口由 main 负责
 * @param pool 数据库连接池
 * @param param1 只读、允许跨域请求来源、KTV 客户端、日志记录开关、静态资源目录
 * @returns 配置完成的 Fastify 应用实例
 */
export function createHttpApp(
  pool: Pool,
  {
    readOnly = false,
    allowedOrigins = [],
    ktv,
    readers = bilibiliReaders,
    readUserCard = (mid, signal) =>
      readPublicUserCard(mid, { policy: bilibili.policy, signal }),
    bilibiliMinLevel = configuredBilibiliMinLevel(),
    logger = true,
    assetDirectory = resolveRuntimePaths().webDirectory,
  }: {
    readOnly?: boolean;
    allowedOrigins?: string[];
    ktv?: KtvClient;
    readers?: SubmissionReaders;
    readUserCard?: UserCardReader;
    bilibiliMinLevel?: number;
    logger?: boolean;
    assetDirectory?: string;
  } = {},
) {
  // 创建 Fastify 应用实例，配置日志、请求体限制、错误处理等
  const app = Fastify({
    // 日志记录配置，启用时记录请求和响应信息，禁用时不记录
    logger: logger
      ? {
          level: "info",
          redact: { paths: ["req", "res", "err"], remove: true },
        }
      : false,
    // 日志控制器配置，禁用请求日志记录
    logController: new LogController({ disableRequestLogging: true }),
    // 请求 ID 配置，禁用请求 ID 生成
    requestIdHeader: false,
    // 请求超时配置，设置请求处理的最大时间为 30 秒
    requestTimeout: 30000,
    // 请求体大小限制
    bodyLimit: requestLimits.decoded,
    // 禁用 HEAD 请求路由注册，避免重复处理
    exposeHeadRoutes: false,
    // 严格模式校验：禁用隐式类型转换、额外字段静默裁剪和默认值填充
    ajv: {
      customOptions: {
        coerceTypes: false,
        removeAdditional: false,
        useDefaults: false,
      },
    },
  });
  // 限制接收完整 HTTP 请求头的超时时间为 15 秒
  app.server.headersTimeout = 15000;
  // 在解析请求体前统一处理压缩编码（如 gzip）
  app.addHook("preParsing", async (request, reply, payload) => {
    if (request.method === "GET" || request.method === "HEAD") return payload;
    const decoded = decodePayload(payload, request.headers["content-encoding"]);
    // 请求体读完时，gzip 可能还在输出解压数据。等响应连接关闭才销毁解压流。
    reply.raw.once("close", () => decoded.destroy());
    return decoded;
  });
  // 注册全局错误处理器，统一格式化错误响应并记录故障日志
  app.setErrorHandler((error, _request, reply) =>
    sendError(reply, error, (cause) =>
      logFault(app.log, "HTTP request failed", cause),
    ),
  );

  // 注册业务 API 与公开 B 站路由，并记录每个路径支持的方法
  const methods = registerApi(
    app,
    { pool, readOnly, ktv, readers, readUserCard, bilibiliMinLevel },
    allowedOrigins,
  );
  const publicMethods = registerBilibili(app, allowedOrigins);
  // 兜底路由：处理 CORS 预检、已知路径的 405/403，其余请求交给静态资源服务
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
      // 命中已知 API 路径但未通过预检，说明跨站来源不在白名单内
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
