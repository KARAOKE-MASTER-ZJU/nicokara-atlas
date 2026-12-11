import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveSearchPolicy, createVideoReader } from "@atlas/bilibili";

const ordinary = "/x/web-interface/view",
  signed = "/x/web-interface/wbi/view";
const retryMs = 30 * 60 * 1000;
function fixture() {
  const state = {
      clock: 1000,
      blocked: true,
      signedCode: 0,
      visitor: "three",
      primaryCode: 0,
    },
    calls = [];
  const fetcher = async (raw, options) => {
    const url = new URL(raw);
    calls.push({ path: url.pathname, at: state.clock });
    if (url.pathname === ordinary)
      return state.blocked
        ? new Response("blocked", { status: 412 })
        : Response.json({
            code: state.primaryCode,
            data: { title: "ordinary" },
          });
    if (url.hostname === "www.bilibili.com")
      return new Response("", {
        headers: { "set-cookie": `buvid3=${state.visitor}; Path=/` },
      });
    if (url.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_4: "four" } });
    if (url.pathname === "/x/web-interface/nav")
      return Response.json({
        code: -101,
        data: {
          wbi_img: {
            img_url: "https://x/" + "a".repeat(32) + ".png",
            sub_url: "https://x/" + "b".repeat(32) + ".png",
          },
        },
      });
    assert.equal(url.pathname, signed);
    assert.match(url.searchParams.get("w_rid"), /^[a-f0-9]{32}$/);
    const cookies = new Headers(options.headers).get("cookie")?.split("; ");
    if (!cookies?.includes("buvid3=" + state.visitor))
      return new Response("expired visitor", { status: 503 });
    return Response.json({ code: state.signedCode, data: { title: "signed" } });
  };
  return {
    state,
    calls,
    fetcher,
    reader: (options) =>
      createVideoReader({ fetcher, now: () => state.clock, ...options }),
    count: (path) => calls.filter((call) => call.path === path).length,
  };
}

test("blocked ordinary endpoint is skipped across new video readers, then probed after backoff", async () => {
  for (const recovers of [false, true]) {
    const f = fixture();
    assert.equal(
      (await f.reader().details("BV0000000000")).data.title,
      "signed",
    );
    await f.reader().details("BV0000000001");
    assert.equal(f.count(ordinary), 1);
    assert.equal(f.count(signed), 2);
    assert.equal(f.count("/x/web-interface/nav"), 1);
    f.state.clock += retryMs - 1;
    await f.reader().details("BV0000000002");
    assert.equal(f.count(ordinary), 1);
    f.state.clock++;
    f.state.blocked = !recovers;
    assert.equal(
      (await f.reader().details("BV0000000003")).data.title,
      recovers ? "ordinary" : "signed",
    );
    assert.equal(f.count(ordinary), 2);
    await f.reader().details("BV0000000004");
    assert.equal(f.count(ordinary), recovers ? 3 : 2);
  }
});

test("a home page that redirects still yields the visitor session for signed details", async () => {
  const f = fixture();
  const redirects = [];
  // Like fetch itself: a redirect only fails the request when the caller forbids following it.
  const fetcher = async (raw, options) => {
    const url = new URL(raw);
    redirects.push([url.hostname, options?.redirect]);
    if (url.hostname === "www.bilibili.com" && options?.redirect === "error")
      throw new TypeError("fetch failed", {
        cause: new Error("unexpected redirect"),
      });
    return f.fetcher(raw, options);
  };
  const reader = createVideoReader({ fetcher, now: () => f.state.clock });
  assert.equal((await reader.details("BV0000000000")).data.title, "signed");
  // API requests still refuse to be sent anywhere else.
  assert.deepEqual(
    [
      ...new Set(
        redirects
          .filter(([host]) => host === "api.bilibili.com")
          .map(([, mode]) => mode),
      ),
    ],
    ["error"],
  );
});

test("concurrent callers send only one recovery probe while the others keep using signed details", async () => {
  const f = fixture();
  let release;
  const blocked = new Promise((resolve) => (release = resolve));
  const fetcher = async (...args) => {
    if (new URL(args[0]).pathname === ordinary && f.state.clock > retryMs)
      await blocked;
    return f.fetcher(...args);
  };
  const reader = () => createVideoReader({ fetcher, now: () => f.state.clock });
  await reader().details("BV0000000000");
  f.state.clock += retryMs;
  f.state.blocked = false;
  const probing = reader().details("BV0000000001");
  assert.equal((await reader().details("BV0000000002")).data.title, "signed");
  release();
  assert.equal((await probing).data.title, "ordinary");
  assert.equal(f.count(ordinary), 2);
});

test("healthy ordinary requests do not initialize signed sessions, including concurrent callers", async () => {
  const f = fixture();
  f.state.blocked = false;
  const result = await Promise.all(
    [0, 1].map((i) => f.reader().details("BV000000000" + i)),
  );
  assert(result.every((body) => body.data.title === "ordinary"));
  assert.equal(f.count(ordinary), 2);
  assert.equal(f.calls.length, 2);
});

test("ordinary network errors and cancellation do not poison endpoint selection", async () => {
  for (const cancelled of [false, true]) {
    const f = fixture(),
      controller = new AbortController();
    f.state.blocked = false;
    let first = true;
    const fetcher = async (...args) => {
      if (first) {
        first = false;
        if (cancelled) controller.abort();
        return new Response("temporary error", { status: 503 });
      }
      return f.fetcher(...args);
    };
    await assert.rejects(
      createVideoReader({ fetcher, signal: controller.signal }).details(
        "BV0000000000",
      ),
      (error) =>
        cancelled ? error.name === "AbortError" : error.httpStatus === 503,
    );
    assert.equal(
      (await createVideoReader({ fetcher }).details("BV0000000001")).data.title,
      "ordinary",
    );
    assert.equal(f.calls.length, 1);
  }
});

test("a failed signed session is rebuilt without retrying the known blocked endpoint", async () => {
  const f = fixture();
  await f.reader().details("BV0000000000");
  f.state.visitor = "renewed";
  await assert.rejects(
    f.reader().details("BV0000000001"),
    (error) => error.httpStatus === 503 && error.stage === "签名视频详情",
  );
  assert.equal((await f.reader().details("BV0000000002")).data.title, "signed");
  assert.equal(f.count(ordinary), 1);
});

test("signed rejections still trigger global cooldown and never mark the resource unavailable", async () => {
  const f = fixture();
  const p = new AdaptiveSearchPolicy({
    now: () => f.state.clock,
    random: () => 0,
    sleep: async (ms) => {
      f.state.clock += ms;
    },
  });
  // Reject preparations too: ordinary + visitor + visitor are three real
  // consecutive rejections, even though later ordinary requests are skipped.
  const fetcher = async (raw) =>
    new URL(raw).pathname === ordinary
      ? f.fetcher(raw)
      : new Response("blocked", { status: 412 });
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      createVideoReader({
        fetcher,
        now: () => f.state.clock,
        run: (operation) => p.run(operation),
      }).details("BV0000000000", { allowUnavailable: true }),
      (error) => error.searchRejected === true,
    );
  assert.equal(p.snapshot().cooldownUntil, f.state.clock + 180000);
  assert.equal(p.snapshot().tier, 4);
});

test("cached signed routing preserves real unavailable results and aborts without another request", async () => {
  const f = fixture();
  await f.reader().details("BV0000000000");
  for (const code of [62012, -404, 62002, 62004]) {
    f.state.signedCode = code;
    assert.equal(
      (await f.reader().details("BV0000000001", { allowUnavailable: true }))
        .code,
      code,
    );
  }
  assert.equal(f.count(ordinary), 1);
  const before = f.calls.length;
  await assert.rejects(
    f.reader({ signal: AbortSignal.abort() }).details("BV0000000002"),
    { name: "AbortError" },
  );
  assert.equal(f.calls.length, before);
});

test("sustained signed successes recover a persisted slow policy and retain request spacing", async () => {
  const f = fixture();
  const policy = new AdaptiveSearchPolicy({
    now: () => f.state.clock,
    random: () => 0,
    state: {
      tier: 4,
      recent: Array.from({ length: 20 }, (_, i) => Boolean(i % 2)),
    },
    sleep: async (ms) => {
      f.state.clock += ms;
    },
  });
  const slowMinimum = policy.snapshot().intervalSeconds[0] * 1000;
  for (let i = 0; i < 45; i++)
    await f
      .reader({ run: (operation) => policy.run(operation) })
      .details("BV" + String(i).padStart(10, "0"));
  assert.equal(f.count(ordinary), 1);
  assert.equal(policy.snapshot().tier, 0);
  assert.equal(policy.snapshot().rejected, 0);
  const minimum = policy.snapshot().intervalSeconds[0] * 1000;
  const gaps = f.calls.slice(1).map((call, i) => call.at - f.calls[i].at);
  assert.ok(gaps[0] >= slowMinimum);
  assert.ok(gaps.at(-1) < slowMinimum);
  assert.ok(gaps.every((ms) => ms >= minimum));
});
