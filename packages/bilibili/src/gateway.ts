import { createHash } from "node:crypto";
import type {
  BilibiliError,
  Fetcher,
  SearchAdmission,
  UpstreamEnvelope,
  VisitorFingerprint,
  WbiImages,
} from "./model.js";
import { fetchUpstream } from "./upstream.js";

const home = "https://www.bilibili.com/";
const fingerUrl = "https://api.bilibili.com/x/frontend/finger/spi";
const navUrl = "https://api.bilibili.com/x/web-interface/nav";
const sessionMs = 30 * 60 * 1000;
const userAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";

interface VisitorSession {
  cookie: string;
  images: WbiImages;
  expiresAt: number;
}
export interface GatewayRequest<T> {
  /** 成功响应的数据可疑时，按原请求节奏重试两次，仍然可疑就按请求被拒处理。 */
  suspicious?: (body: T) => boolean;
  /** 出错时报告的读取名称 */
  label: string;
  signal?: AbortSignal;
  referer?: string;
  /** 有值时 url 只写到路径，这些参数签名后作为查询串 */
  sign?: Record<string, unknown>;
  /** 这些业务码按正常响应返回，由调用方解释 */
  allowedCodes?: readonly number[];
  /** false：不排队、不计入按路径限速，用于用户正在等的单次核对 */
  limited?: boolean;
  timeoutMs?: number;
}
export type BilibiliGateway = ReturnType<typeof createBilibiliGateway>;

export async function buildVisitorCookie(
  setCookies: readonly string[],
  loadFinger: (
    cookie: string,
  ) => Promise<VisitorFingerprint | null | undefined>,
  now = Date.now,
) {
  const cookies = new Map<string, string>();
  for (const value of setCookies) {
    const pair = String(value).split(";")[0],
      index = pair.indexOf("=");
    if (index > 0)
      cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1));
  }
  if (!cookies.get("buvid3") || !cookies.get("buvid4")) {
    const finger = await loadFinger(
      [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
    );
    if (!cookies.get("buvid3") && finger?.b_3)
      cookies.set("buvid3", finger.b_3);
    if (!cookies.get("buvid4") && finger?.b_4)
      cookies.set("buvid4", finger.b_4);
  }
  if (!cookies.get("b_nut"))
    cookies.set("b_nut", String(Math.floor(now() / 1000)));
  return [...cookies].map(([key, value]) => `${key}=${value}`).join("; ");
}

const mixin = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];
function signingSalt(images: WbiImages | undefined) {
  const keys = (["img_url", "sub_url"] as const)
    .map(
      (k) =>
        String(images?.[k] || "")
          .split("/")
          .at(-1)
          ?.split(".")[0],
    )
    .join("");
  if (keys.length !== 64) throw Error("无法取得 B 站接口签名，请稍后继续");
  return mixin
    .map((i) => keys[i])
    .join("")
    .slice(0, 32);
}
function signSourceQuery(
  params: Record<string, unknown>,
  images: WbiImages | undefined,
  now = Date.now(),
) {
  const salt = signingSalt(images);
  const input: Record<string, unknown> = {
    ...params,
    wts: Math.floor(now / 1000),
  };
  const query = Object.keys(input)
    .sort()
    .map(
      (k) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(String(input[k]).replace(/[!'()*]/g, ""))}`,
    )
    .join("&");
  return (
    query +
    "&w_rid=" +
    createHash("md5")
      .update(query + salt)
      .digest("hex")
  );
}

// 临时排查用，之后撤掉。仅记录投稿列表的公开参数和响应头，不记录会话或 WBI 签名。
function logSuspiciousPage(
  address: string,
  attempt: number,
  response: Response,
  text: string,
  body: unknown,
) {
  const url = new URL(address);
  const params = new Set([
    "type",
    "biz_id",
    "otype",
    "ps",
    "direction",
    "desc",
    "sort_field",
    "tid",
    "with_current",
    "oid",
  ]);
  const headers = new Set([
    "content-type",
    "date",
    "cache-control",
    "age",
    "expires",
    "last-modified",
    "x-cache",
    "x-cache-hits",
    "via",
  ]);
  // 原文保留空格和换行。上游若回显了会话或签名信息，整段正文不落日志。
  const sensitive =
    /cookie|sessdata|buvid|b_3|b_4|b_nut|bili_jct|session|visitor|w_rid|wts|wbi_img/i.test(
      JSON.stringify(body),
    );
  const buffer = Buffer.alloc(4096);
  const length = sensitive ? 0 : buffer.write(text);
  console.warn(
    "BILIBILI_SUSPICIOUS_PAGE",
    JSON.stringify({
      time: new Date().toISOString(),
      path: url.pathname,
      query: Object.fromEntries(
        [...url.searchParams].filter(([key]) => params.has(key)),
      ),
      attempt,
      httpStatus: response.status,
      headers: Object.fromEntries(
        [...response.headers].filter(([key]) => headers.has(key)),
      ),
      body: sensitive ? "[redacted]" : buffer.toString("utf8", 0, length),
      truncated: !sensitive && Buffer.byteLength(text) > length,
    }),
  );
}

function failure(
  stage: string,
  {
    httpStatus,
    upstreamCode,
    message,
    hasVoucher = false,
    suspicious = false,
  }: {
    httpStatus?: number;
    upstreamCode?: number;
    message?: string;
    hasVoucher?: boolean;
    suspicious?: boolean;
  } = {},
): BilibiliError {
  // 全站只在这里判定「被拒」：按路径限速据此暂停，会话据此作废。
  const rejected =
    [412, 429].includes(httpStatus!) ||
    [-352, -412, -509].includes(upstreamCode!) ||
    hasVoucher ||
    suspicious;
  const detail = [
    httpStatus != null ? "HTTP " + httpStatus : "",
    upstreamCode != null ? "code " + upstreamCode : "",
    hasVoucher ? "需要验证" : "",
    message || "",
  ]
    .filter(Boolean)
    .join(" / ");
  return Object.assign(
    Error(
      suspicious
        ? `${stage}连续返回可疑数据，请稍后继续`
        : `${stage}${rejected ? "被 B 站风控拦截" : "读取失败"}${detail ? "：" + detail : ""}`,
    ),
    {
      code: rejected ? "BILIBILI_REQUEST_REJECTED" : "BILIBILI_UPSTREAM_ERROR",
      stage,
      httpStatus,
      upstreamCode,
      hasVoucher,
      searchRejected: rejected,
      retryable: true,
    },
  );
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * 全站唯一的 B 站请求出口：共用一个匿名访客会话，统一带 Cookie 和请求头、
 * 按需签名、超时，经过按路径限速，并且只在这里判定请求是否被拒。
 */
export function createBilibiliGateway({
  fetcher = fetchUpstream,
  policy,
  now = Date.now,
}: {
  fetcher?: Fetcher;
  policy: SearchAdmission;
  now?: () => number;
}) {
  let current: VisitorSession | null = null;
  let building: Promise<VisitorSession> | null = null;

  const options = ({
    cookie,
    referer = home,
    signal,
    timeoutMs = 15000,
  }: {
    cookie?: string;
    referer?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): RequestInit => ({
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
    headers: {
      Referer: referer,
      "User-Agent": userAgent,
      Accept: "application/json, text/plain, */*",
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });

  const send = async <T>(
    url: string,
    label: string,
    {
      allowedCodes = [],
      anonymousNav = false,
      capture,
      ...request
    }: Parameters<typeof options>[0] & {
      allowedCodes?: readonly number[];
      anonymousNav?: boolean;
      capture?: (response: Response, text: string) => void;
    },
  ): Promise<T> => {
    let upstream;
    try {
      upstream = await fetcher(url, options(request));
    } catch (cause) {
      const error = cause as Error;
      request.signal?.throwIfAborted();
      throw failure(label, {
        message: error.name === "TimeoutError" ? "请求超时" : error.message,
      });
    }
    const voucherHeader = !!upstream.headers.get("x-bili-gaia-vvoucher");
    if (!upstream.ok)
      throw failure(label, {
        httpStatus: upstream.status,
        hasVoucher: voucherHeader,
      });
    let raw: unknown;
    try {
      if (capture) {
        const text = await upstream.text();
        raw = JSON.parse(text);
        capture(upstream, text);
      } else raw = await upstream.json();
    } catch {
      request.signal?.throwIfAborted();
      throw failure(label, {
        httpStatus: upstream.status,
        message: "返回内容不是有效 JSON",
      });
    }
    const body = raw as UpstreamEnvelope<{
      v_voucher?: unknown;
      wbi_img?: WbiImages;
    }> | null;
    const hasVoucher = voucherHeader || !!body?.data?.v_voucher;
    if (
      !body ||
      hasVoucher ||
      (body.code !== 0 &&
        !allowedCodes.includes(body.code) &&
        // 匿名访客取签名密钥时 nav 返回「未登录」，但密钥照常给出。
        !(anonymousNav && body.code === -101 && body.data?.wbi_img))
    )
      throw failure(label, {
        httpStatus: upstream.status,
        upstreamCode: body?.code,
        message: body?.message,
        hasVoucher,
      });
    return raw as T;
  };

  // 像浏览器第一次打开 B 站：首页拿 Cookie，spi 补全访客标识，nav 取签名密钥。
  // 这三个请求总是经过按路径限速，不论触发它们的请求是否限速。
  const build = async (): Promise<VisitorSession> => {
    const setCookies = await policy.run(
      async () => {
        let page;
        try {
          // 中国大陆以外的出口会被重定向到地区首页。
          page = await fetcher(home, { ...options({}), redirect: "follow" });
        } catch (cause) {
          const error = cause as Error;
          throw failure("匿名访客初始化", {
            message: error.name === "TimeoutError" ? "请求超时" : error.message,
          });
        }
        if (!page.ok)
          throw failure("匿名访客初始化", { httpStatus: page.status });
        await page.body?.cancel();
        return typeof page.headers.getSetCookie === "function"
          ? page.headers.getSetCookie()
          : [page.headers.get("set-cookie") || ""];
      },
      undefined,
      home,
      { label: "匿名访客初始化" },
    );
    const cookie = await buildVisitorCookie(
      setCookies,
      async (existing) =>
        (
          await policy.run(
            () =>
              send<UpstreamEnvelope<VisitorFingerprint>>(
                fingerUrl,
                "匿名访客标识",
                { cookie: existing },
              ),
            undefined,
            fingerUrl,
            { label: "匿名访客标识" },
          )
        ).data,
      now,
    );
    const nav = await policy.run(
      () =>
        send<UpstreamEnvelope<{ wbi_img: WbiImages }>>(navUrl, "访客签名密钥", {
          cookie,
          anonymousNav: true,
        }),
      undefined,
      navUrl,
      { label: "访客签名密钥" },
    );
    signingSalt(nav.data?.wbi_img);
    return { cookie, images: nav.data.wbi_img, expiresAt: now() + sessionMs };
  };

  // 并发请求同时发现没有会话时只建一次；调用方取消只影响自己的等待。
  const session = (signal?: AbortSignal) => {
    if (current && current.expiresAt > now()) return Promise.resolve(current);
    building ??= build()
      .then((built) => (current = built))
      .finally(() => (building = null));
    return abortable(building, signal);
  };

  /**
   * 带访客会话发出一个 B 站请求，返回原始 JSON。
   * 被拒时丢弃这次用到的会话，下一次请求重建；当次不重试，退避交给按路径限速。
   */
  const get = async <T extends { code: number }>(
    url: string,
    {
      label,
      signal,
      referer,
      sign,
      allowedCodes,
      limited = true,
      timeoutMs,
      suspicious,
    }: GatewayRequest<T>,
  ): Promise<T> => {
    signal?.throwIfAborted();
    if (limited) policy.assertAvailable?.(url, label);
    // 先在排队之外拿到会话，建会话的失败不记到这个请求的路径上。
    const ready = await session(signal);
    let retries = 0;
    const request = async () => {
      const used = current && current.expiresAt > now() ? current : ready;
      const address = sign
        ? url + "?" + signSourceQuery(sign, used.images, now())
        : url;
      try {
        let logPage: ((body: T) => void) | undefined;
        const body = await send<T>(address, label, {
          cookie: used.cookie,
          referer,
          signal,
          timeoutMs,
          allowedCodes,
          capture: suspicious
            ? (response, text) => {
                logPage = (body) =>
                  logSuspiciousPage(address, retries + 1, response, text, body);
              }
            : undefined,
        });
        if (body.code === 0 && suspicious?.(body)) {
          logPage?.(body);
          if (retries++ < 2) return null;
          throw failure(label, { suspicious: true });
        }
        return body;
      } catch (error) {
        if ((error as BilibiliError).searchRejected && current === used)
          current = null;
        throw error;
      }
    };
    for (;;) {
      const body = limited
        ? await policy.run(request, signal, url, {
            label,
            isSuccess: (body) => body?.code === 0,
          })
        : await request();
      if (body !== null) return body;
    }
  };

  return { get };
}
