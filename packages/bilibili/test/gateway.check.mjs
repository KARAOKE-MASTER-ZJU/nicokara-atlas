import test from "node:test";
import assert from "node:assert/strict";
import { BilibiliRequestPolicy, createBilibiliClient } from "@atlas/bilibili";
import { visitorImages } from "../../../tests/helpers/bilibili-visitor.mjs";

const detailsPath = "/x/web-interface/wbi/view";
const detailsKey = "api.bilibili.com" + detailsPath;
const video = {
  bvid: "BV1qs411Z7KX",
  title: "Song",
  pages: [{ page: 1, cid: 1, part: "Song", duration: 120 }],
};
const answers = {
  [detailsPath]: () => Response.json({ code: 0, data: video }),
  "/x/tag/archive/tags": () => Response.json({ code: 0, data: [] }),
  "/x/web-interface/card": () =>
    Response.json({
      code: 0,
      data: {
        card: {
          mid: "1",
          name: "UP",
          sign: "",
          level_info: { current_level: 1 },
        },
      },
    }),
  "/x/v3/fav/resource/list": () =>
    Response.json({
      code: 0,
      data: { info: { media_count: 0 }, medias: null, has_more: false },
    }),
};

function fixture({ states } = {}) {
  const state = {
    clock: 1000,
    visitor: "three",
    finger: () => Response.json({ code: 0, data: { b_4: "four" } }),
    home: async () =>
      new Response("", {
        headers: { "set-cookie": `buvid3=${state.visitor}; Path=/` },
      }),
    respond: (url) => answers[url.pathname](url),
  };
  const calls = [];
  const fetcher = async (raw, options = {}) => {
    const url = new URL(raw);
    calls.push({
      url,
      path: url.hostname === "www.bilibili.com" ? "home" : url.pathname,
      at: state.clock,
      cookie: new Headers(options.headers).get("cookie") ?? "",
      redirect: options.redirect,
    });
    if (url.hostname === "www.bilibili.com") return state.home();
    if (url.pathname === "/x/frontend/finger/spi") return state.finger();
    if (url.pathname === "/x/web-interface/nav")
      return Response.json({ code: -101, data: { wbi_img: visitorImages } });
    return state.respond(url);
  };
  const policy = new BilibiliRequestPolicy({
    now: () => state.clock,
    random: () => 0,
    sleep: async (ms) => {
      state.clock += ms;
    },
    states,
  });
  return {
    state,
    calls,
    policy,
    client: createBilibiliClient({ policy, fetcher }),
    count: (path) => calls.filter((call) => call.path === path).length,
  };
}

test("every read shares one visitor session and sends it with each request", async () => {
  const f = fixture();
  assert.equal(
    (await f.client.videoDetails("BV1qs411Z7KX")).data.title,
    "Song",
  );
  assert.equal((await f.client.readUserCard("1")).name, "UP");
  const collection = await f.client.readCollection({
    url: "https://www.bilibili.com/video/BV1qs411Z7KX/",
  });
  assert.equal(collection.status, 200);
  const favorite = await f.client.readSourcePage({
    kind: "favorite",
    input: "789",
  });
  assert.equal(favorite.status, 200);
  assert.equal(f.count("home"), 1);
  assert.equal(f.count("/x/frontend/finger/spi"), 1);
  assert.equal(f.count("/x/web-interface/nav"), 1);
  const reads = f.calls.filter(
    (call) =>
      !["home", "/x/frontend/finger/spi", "/x/web-interface/nav"].includes(
        call.path,
      ),
  );
  assert.equal(reads.length, 5);
  for (const call of reads)
    assert.match(call.cookie, /(^|; )buvid3=three; buvid4=four(;|$)/);
  for (const call of reads.filter((call) => call.path === detailsPath)) {
    assert.equal(call.url.searchParams.get("bvid"), "BV1qs411Z7KX");
    assert.match(call.url.searchParams.get("w_rid"), /^[a-f0-9]{32}$/);
  }
});

test("a home page that redirects still yields the visitor session; API requests never follow redirects", async () => {
  const f = fixture();
  const home = f.state.home;
  // Like fetch itself: a redirect only fails the request when the caller forbids following it.
  f.state.home = async () => {
    if (f.calls.at(-1).redirect === "error")
      throw new TypeError("fetch failed", {
        cause: new Error("unexpected redirect"),
      });
    return home();
  };
  assert.equal(
    (await f.client.videoDetails("BV1qs411Z7KX")).data.title,
    "Song",
  );
  assert.deepEqual(
    [
      ...new Set(
        f.calls
          .filter((call) => call.path !== "home")
          .map((call) => call.redirect),
      ),
    ],
    ["error"],
  );
});

test("concurrent reads build the session once, including reads outside the rate policy", async () => {
  const f = fixture();
  const results = await Promise.all(
    [0, 1, 2, 3].map(() =>
      f.client.videoDetails("BV1qs411Z7KX", { limited: false }),
    ),
  );
  assert(results.every((body) => body.data.title === "Song"));
  assert.equal(f.count("home"), 1);
  assert.equal(f.count("/x/frontend/finger/spi"), 1);
  assert.equal(f.count("/x/web-interface/nav"), 1);
  assert.equal(f.count(detailsPath), 4);
});

test("session requests always pass the rate policy; unlimited reads stay outside it", async () => {
  const f = fixture();
  await f.client.videoDetails("BV1qs411Z7KX", { limited: false });
  const keys = () => f.policy.snapshots().map(([key]) => key);
  assert.deepEqual(keys().sort(), [
    "api.bilibili.com/x/frontend/finger/spi",
    "api.bilibili.com/x/web-interface/nav",
    "www.bilibili.com/",
  ]);
  await f.client.videoDetails("BV1qs411Z7KX");
  assert(keys().includes(detailsKey));
});

test("a rejected read discards the session without retrying; the next read rebuilds it", async () => {
  const f = fixture();
  await f.client.videoDetails("BV1qs411Z7KX");
  f.state.respond = () => new Response("blocked", { status: 412 });
  await assert.rejects(
    f.client.videoDetails("BV1qs411Z7KX"),
    (error) => error.searchRejected === true && error.httpStatus === 412,
  );
  assert.equal(f.count(detailsPath), 2);
  assert.equal(f.count("home"), 1);
  f.state.visitor = "renewed";
  f.state.respond = (url) => answers[url.pathname](url);
  await f.client.videoDetails("BV1qs411Z7KX");
  assert.equal(f.count("home"), 2);
  assert.match(f.calls.at(-1).cookie, /buvid3=renewed/);
});

test("rejection is judged the same way for every read, and only rejection discards the session", async () => {
  const rejected = [
    () => new Response("", { status: 412 }),
    () => new Response("", { status: 429 }),
    () => Response.json({ code: -352 }),
    () => Response.json({ code: -412 }),
    () => Response.json({ code: -509 }),
    () => Response.json({ code: 0, data: { v_voucher: "challenge" } }),
    () =>
      Response.json(
        { code: 0, data: video },
        { headers: { "x-bili-gaia-vvoucher": "challenge" } },
      ),
    () =>
      new Response("", {
        status: 403,
        headers: { "x-bili-gaia-vvoucher": "challenge" },
      }),
  ];
  const failed = [
    () => new Response("", { status: 503 }),
    () => Response.json({ code: -400, message: "bad request" }),
    () => new Response("not json"),
  ];
  for (const [answer, isRejected] of [
    ...rejected.map((answer) => [answer, true]),
    ...failed.map((answer) => [answer, false]),
  ]) {
    for (const read of [
      (client) => client.videoDetails("BV1qs411Z7KX", { limited: false }),
      (client) => client.readUserCard("1"),
    ]) {
      const f = fixture();
      await f.client.videoDetails("BV1qs411Z7KX");
      f.state.respond = answer;
      await assert.rejects(read(f.client), (error) => {
        assert.equal(error.searchRejected, isRejected);
        assert.equal(
          error.code,
          isRejected ? "BILIBILI_REQUEST_REJECTED" : "BILIBILI_UPSTREAM_ERROR",
        );
        assert.equal(error.retryable, true);
        return true;
      });
      f.state.respond = (url) => answers[url.pathname](url);
      await f.client.videoDetails("BV1qs411Z7KX");
      assert.equal(f.count("home"), isRejected ? 2 : 1);
    }
  }
});

test("a failed session build is a retryable error and the next read builds again", async () => {
  const f = fixture();
  const finger = f.state.finger;
  f.state.finger = () => new Response("", { status: 412 });
  await assert.rejects(
    f.client.videoDetails("BV1qs411Z7KX"),
    (error) => error.stage === "匿名访客标识" && error.retryable === true,
  );
  assert.equal(f.count(detailsPath), 0);
  f.state.finger = finger;
  assert.equal(
    (await f.client.videoDetails("BV1qs411Z7KX")).data.title,
    "Song",
  );
  assert.equal(f.count("home"), 2);
});

test("one caller cancelling does not fail others waiting for the same session build", async () => {
  const f = fixture();
  const home = f.state.home;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  f.state.home = async () => {
    await held;
    return home();
  };
  const controller = new AbortController();
  const cancelled = f.client.videoDetails("BV1qs411Z7KX", {
    limited: false,
    signal: controller.signal,
  });
  const waiting = f.client.videoDetails("BV1qs411Z7KX", { limited: false });
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  release();
  assert.equal((await waiting).data.title, "Song");
  assert.equal(f.count("home"), 1);
  assert.equal(f.count(detailsPath), 1);
});

test("unavailable videos return their code when allowed; an aborted read sends nothing", async () => {
  const f = fixture();
  for (const code of [62012, -404, 62002, 62004]) {
    f.state.respond = () => Response.json({ code });
    assert.equal(
      (
        await f.client.videoDetails("BV1qs411Z7KX", {
          allowUnavailable: true,
        })
      ).code,
      code,
    );
    await assert.rejects(
      f.client.videoDetails("BV1qs411Z7KX"),
      (error) => error.upstreamCode === code && !error.searchRejected,
    );
  }
  const before = f.calls.length;
  await assert.rejects(
    f.client.videoDetails("BV1qs411Z7KX", { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  assert.equal(f.calls.length, before);
});

test("rejected reads reach the rate policy and never mark a video unavailable", async () => {
  const f = fixture();
  f.state.respond = () => new Response("blocked", { status: 412 });
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      f.client.videoDetails("BV1qs411Z7KX", { allowUnavailable: true }),
      (error) => error.searchRejected === true,
    );
  const snapshot = f.policy.snapshot("https://api.bilibili.com" + detailsPath);
  assert.equal(snapshot.cooldownUntil, f.state.clock + 180000);
  assert.equal(snapshot.tier, 4);
});

test("sustained signed successes recover a persisted slow policy and retain request spacing", async () => {
  const f = fixture({
    states: new Map([
      [
        detailsKey,
        {
          tier: 4,
          recent: Array.from({ length: 20 }, (_, i) => Boolean(i % 2)),
        },
      ],
    ]),
  });
  const url = "https://api.bilibili.com" + detailsPath;
  const slowMinimum = f.policy.snapshot(url).intervalSeconds[0] * 1000;
  for (let i = 0; i < 45; i++)
    await f.client.videoDetails("BV" + String(i).padStart(10, "0"));
  const snapshot = f.policy.snapshot(url);
  assert.equal(snapshot.tier, 0);
  assert.equal(snapshot.rejected, 0);
  const minimum = snapshot.intervalSeconds[0] * 1000;
  const details = f.calls.filter((call) => call.path === detailsPath);
  const gaps = details.slice(1).map((call, i) => call.at - details[i].at);
  assert.ok(gaps[0] >= slowMinimum);
  assert.ok(gaps.at(-1) < slowMinimum);
  assert.ok(gaps.every((ms) => ms >= minimum));
});
