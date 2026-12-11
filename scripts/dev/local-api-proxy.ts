// The development proxy gets its upstream from the environment.
export const isAllowedLocalHost = (hostname: string, allowAnyHost = false) =>
  allowAnyHost || ["127.0.0.1", "localhost", "[::1]"].includes(hostname);

export function resolveLocalUpstream(env = process.env) {
  if (!env.NICOKARA_API_UPSTREAM) return "";
  const url = new URL(env.NICOKARA_API_UPSTREAM);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "NICOKARA_API_UPSTREAM must be an HTTP origin without credentials or a path",
    );
  if (
    !isAllowedLocalHost(url.hostname, env.NICOKARA_ALLOW_REMOTE_API === "true")
  )
    throw new Error(
      "Remote API disabled. Use a local backend, or explicitly set NICOKARA_ALLOW_REMOTE_API=true for production access.",
    );
  return url.origin;
}
const localCookie = "atlas_local_session";
export async function proxyLocalApi(
  request: Request,
  {
    fetcher = fetch,
    upstream = resolveLocalUpstream(),
    allowAnyHost = false,
  } = {},
) {
  const url = new URL(request.url),
    origin = request.headers.get("Origin");
  if (
    !isAllowedLocalHost(url.hostname, allowAnyHost) ||
    (origin && origin !== url.origin) ||
    request.method === "OPTIONS"
  )
    return Response.json(
      { message: "不允许跨站访问本地代理" },
      { status: 403 },
    );
  if (!upstream)
    return Response.json(
      {
        message: "本地模式未连接后端；请配置独立的开发 API",
        code: "LOCAL_API_DISABLED",
      },
      { status: 503 },
    );
  const headers = new Headers();
  for (const name of ["Content-Type", "Content-Encoding", "Authorization"])
    if (request.headers.has(name))
      headers.set(name, request.headers.get(name)!);
  headers.set("Origin", upstream);
  const cookie = (request.headers.get("Cookie") || "")
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(localCookie + "="));
  if (cookie)
    headers.set(
      "Cookie",
      "__Host-atlas_session=" + cookie.slice(localCookie.length + 1),
    );
  const response = await fetcher(upstream + url.pathname + url.search, {
    method: request.method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(90000),
    ...(!["GET", "HEAD"].includes(request.method)
      ? { body: await request.arrayBuffer() }
      : {}),
  });
  const outgoing = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": response.headers.get("Content-Type") || "application/json",
  });
  // Keep development cookies HttpOnly, host-only and SameSite=Strict on local HTTP.
  for (const value of response.headers.getSetCookie()) {
    if (value.startsWith("__Host-atlas_session="))
      outgoing.append(
        "Set-Cookie",
        value
          .replace("__Host-atlas_session=", localCookie + "=")
          .replace(/;\s*Secure\b/gi, ""),
      );
  }
  return new Response(response.body, {
    status: response.status,
    headers: outgoing,
  });
}
