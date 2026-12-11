import test from "node:test";
import assert from "node:assert/strict";
import {
  proxyLocalApi,
  resolveLocalUpstream,
} from "../../scripts/dev/local-api-proxy.ts";
const upstreamOrigin = "http://127.0.0.1:8788";
test("loopback proxy translates HttpOnly session cookies and retains request content", async () => {
  let outgoing;
  const response = await proxyLocalApi(
    new Request("http://127.0.0.1:8787/api/users/login", {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:8787",
        "Content-Type": "application/json",
        Cookie: "unrelated=secret; atlas_local_session=local-token",
      },
      body: '{"username":"test","password":"test"}',
    }),
    {
      upstream: upstreamOrigin,
      fetcher: async (url, options) => {
        outgoing = { url, options };
        assert.equal(
          Buffer.from(options.body).toString(),
          '{"username":"test","password":"test"}',
        );
        return new Response("{}", {
          headers: {
            "Set-Cookie":
              "__Host-atlas_session=new-token; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000",
          },
        });
      },
    },
  );
  assert.equal(outgoing.url, upstreamOrigin + "/api/users/login");
  assert.equal(
    outgoing.options.headers.get("Cookie"),
    "__Host-atlas_session=local-token",
  );
  assert.equal(outgoing.options.headers.get("Origin"), upstreamOrigin);
  assert.equal(outgoing.options.redirect, "manual");
  const cookie = response.headers.get("Set-Cookie");
  assert.match(cookie, /atlas_local_session=new-token/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /Secure|__Host-/);
});
test("fresh clones cannot forward requests to production", async () => {
  assert.equal(resolveLocalUpstream({}), "");
  assert.equal(
    resolveLocalUpstream({ NICOKARA_API_UPSTREAM: upstreamOrigin }),
    upstreamOrigin,
  );
  assert.throws(
    () =>
      resolveLocalUpstream({
        NICOKARA_API_UPSTREAM: "https://production.example",
      }),
    /Remote API disabled/,
  );
  assert.equal(
    resolveLocalUpstream({
      NICOKARA_API_UPSTREAM: "https://production.example",
      NICOKARA_ALLOW_REMOTE_API: "true",
    }),
    "https://production.example",
  );
  for (const url of [
    "file:///tmp/api",
    "https://user:password@example.test",
    "http://localhost/api",
    "http://localhost/?host=example.test",
  ])
    assert.throws(() =>
      resolveLocalUpstream({
        NICOKARA_API_UPSTREAM: url,
        NICOKARA_ALLOW_REMOTE_API: "true",
      }),
    );
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const response = await proxyLocalApi(
      new Request("http://localhost:8787/api/library", { method }),
      {
        upstream: "",
        fetcher: () => {
          throw Error("Must not reach a backend");
        },
      },
    );
    assert.equal(response.status, 503);
  }
});
test("host forgery and cross-origin access never reach upstream", async () => {
  const fetcher = () => {
    throw Error("unexpected upstream request");
  };
  for (const [url, origin, method] of [
    ["http://evil.test/api/library", "http://evil.test", "GET"],
    ["http://localhost:8787/api/library", "https://evil.test", "POST"],
    ["http://localhost:8787/api/library", "https://evil.test", "OPTIONS"],
  ]) {
    assert.equal(
      (
        await proxyLocalApi(
          new Request(url, { method, headers: { Origin: origin } }),
          { fetcher },
        )
      ).status,
      403,
    );
  }
});
