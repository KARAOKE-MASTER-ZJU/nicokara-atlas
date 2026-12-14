export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  // 批量提交里出错的那一项（从 0 开始）
  readonly index?: number;

  constructor(message: string, status: number, code?: string, index?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.index = index;
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

let bindRequiredHandler: (() => void) | null = null;

/** 服务端返回 403 BILIBILI_BIND_REQUIRED 时通知界面刷新会话并打开绑定弹窗 */
export function onBindRequired(handler: (() => void) | null) {
  bindRequiredHandler = handler;
}

interface ApiRequestOptions {
  readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly body?: unknown;
  readonly timeout?: number;
  readonly cache?: RequestCache;
}

const requestTooLarge = () =>
  new ApiError(
    "本次修改超过大小限制，请分几次保存，编辑内容已保留",
    413,
    "REQUEST_TOO_LARGE",
  );

async function libraryBody(json: string, headers: Record<string, string>) {
  if (json.length < 256 * 1024) return json;
  const bytes = new TextEncoder().encode(json),
    wireLimit = 8 * 1024 * 1024;
  if (bytes.length > 64 * 1024 * 1024) throw requestTooLarge();
  if (bytes.length >= 1024 * 1024 && typeof CompressionStream === "function") {
    const compressed = await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
    if (compressed.byteLength > wireLimit) throw requestTooLarge();
    headers["Content-Encoding"] = "gzip";
    return compressed;
  }
  if (bytes.length > wireLimit) throw requestTooLarge();
  return json;
}

export async function apiRequest(
  path: string,
  options: ApiRequestOptions = {},
): Promise<unknown> {
  // 读整个曲库和批量保存的数据量较大：放宽超时，保存时大于 1MiB 压缩上传
  const library =
    path === "/changes" || path === "/library" || path.startsWith("/library?");
  const payload =
    options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> =
    payload === undefined ? {} : { "Content-Type": "application/json" };
  const body =
    library && payload !== undefined
      ? await libraryBody(payload, headers)
      : payload;
  const response = await fetch("/api" + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body,
    credentials: "same-origin",
    cache: options.cache,
    signal: AbortSignal.timeout(options.timeout ?? (library ? 60000 : 15000)),
  });
  if (response.status === 413 && library) throw requestTooLarge();
  if (response.status === 204) return undefined;
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (
      error instanceof Error &&
      ["AbortError", "TimeoutError"].includes(error.name)
    )
      throw error;
    throw new ApiError(
      "服务器响应不完整，请重试",
      response.status,
      "INVALID_RESPONSE",
    );
  }
  if (!response.ok) {
    const record = isRecord(data) ? data : {};
    const code = typeof record.code === "string" ? record.code : undefined;
    if (response.status === 403 && code === "BILIBILI_BIND_REQUIRED")
      bindRequiredHandler?.();
    throw new ApiError(
      typeof record.message === "string"
        ? record.message
        : "请求未成功（" + response.status + "）",
      response.status,
      code,
      typeof record.index === "number" ? record.index : undefined,
    );
  }
  return data;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
