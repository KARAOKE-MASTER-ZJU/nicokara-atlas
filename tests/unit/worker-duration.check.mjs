import test from "node:test";
import assert from "node:assert/strict";
import {
  AdaptiveSearchPolicy,
  createBilibiliClient,
  enrichVideoDuration,
} from "@atlas/bilibili";
let policyClock = 1000;
const policy = new AdaptiveSearchPolicy({
  now: () => policyClock,
  random: () => 0,
  sleep: async (ms) => {
    policyClock += ms;
  },
});

const item = {
  bvid: "BVtest",
  duration: "",
  parts: [
    { page: 1, part: "On", duration: "" },
    { page: 2, part: "Off", duration: "" },
  ],
};
test("preserves stable uploader ID when uploader changes their name", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({
      code: 0,
      data: {
        owner: { mid: 123456, name: "Changed" },
        duration: 240,
        pages: [{ page: 1, duration: 240 }],
      },
    });
  try {
    const result = await enrichVideoDuration({ ...item, author: "Old" });
    assert.equal(result.uploaderId, "123456");
    assert.equal(result.author, "Old");
  } finally {
    globalThis.fetch = original;
  }
});
test("falls back to page list when view is blocked", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).includes("/pagelist")
      ? Response.json({
          code: 0,
          data: [
            { page: 1, part: "On", duration: 245 },
            { page: 2, part: "Off", duration: 240 },
          ],
        })
      : new Response("", { status: 412 });
  try {
    const result = await enrichVideoDuration(item);
    assert.equal(result.duration, "8:05");
    assert.deepEqual(
      result.parts.map((p) => p.duration),
      ["4:05", "4:00"],
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("reads public video page when both API endpoints are blocked", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).includes("www.bilibili.com/video/")
      ? new Response(
          'window.__INITIAL_STATE__={"videoData":{"duration":485,"pages":[{"page":1,"duration":245},{"page":2,"duration":240}]}};(function(){})();',
        )
      : new Response("", { status: 412 });
  try {
    const result = await enrichVideoDuration(item);
    assert.deepEqual(
      result.parts.map((p) => p.duration),
      ["4:05", "4:00"],
    );
    assert.equal(result.parts[0].part, "On");
  } finally {
    globalThis.fetch = original;
  }
});
test("preserves known values if all duration sources fail", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 412 });
  try {
    assert.deepEqual(await enrichVideoDuration(item), {
      ...item,
      uploaderId: null,
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("visitor initialization failure does not prevent a working primary search", async () => {
  const originalFetch = globalThis.fetch;
  const bilibili = createBilibiliClient({ policy });
  const paths = [];
  const cache = { match: async () => null, put: async () => {} };
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path === "/") return new Response("");
    if (path === "/x/frontend/finger/spi")
      return new Response("", { status: 412 });
    if (path === "/x/web-interface/search/type")
      return Response.json({ code: 0, data: { result: [] } });
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    const response = await bilibili.fetch(
      new Request("http://127.0.0.1:8787/api/bilibili-search?keyword=Test"),
      { cache, waitUntil() {} },
    );
    const result = await response.json();
    assert.equal(result.source, "bilibili");
    assert.equal(result.success, true);
    assert.ok(paths.includes("/x/web-interface/search/type"));
    assert.equal(paths.includes("/x/web-interface/nav"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const host of [
  "http://localhost:8787",
  "https://nicokara-atlas.nsh1ro.workers.dev",
])
  test("primary failure never uses community search: " + host, async () => {
    const originalFetch = globalThis.fetch;
    const bilibili = createBilibiliClient({ policy });
    const calls = [];
    const cache = { match: async () => null, put: async () => {} };
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      throw new Error("Network unavailable");
    };
    try {
      const response = await bilibili.fetch(
        new Request(host + "/api/bilibili-search?keyword=Test"),
        { cache, waitUntil() {} },
      );
      assert.equal(response.status, 502);
      assert.equal((await response.json()).success, false);
      assert.ok(calls.length > 0);
      for (const url of calls)
        assert.match(new URL(url).hostname, /(^|\.)bilibili\.com$/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
test("full search follows subsequent pages within the five-page limit for each modifier", async () => {
  const originalFetch = globalThis.fetch;
  const bilibili = createBilibiliClient({ policy });
  const laterPageId = "BV1bb411c7mB";
  const pagesByKeyword = new Map();
  const cache = { match: async () => null, put: async () => {} };
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/")
      return new Response("", { headers: { "set-cookie": "buvid3=test" } });
    if (parsed.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_3: "test", b_4: "four" } });
    if (parsed.pathname.includes("/search/type")) {
      const keyword = parsed.searchParams.get("keyword");
      const page = Number(parsed.searchParams.get("page"));
      if (!pagesByKeyword.has(keyword)) pagesByKeyword.set(keyword, []);
      pagesByKeyword.get(keyword).push(page);
      return Response.json({
        code: 0,
        data: {
          result: [
            {
              bvid: page === 1 ? "BV1aa411c7mA" : laterPageId,
              title: "Test ニコカラ",
              tag: "ニコカラ",
              duration: 180,
            },
          ],
        },
      });
    }
    if (parsed.pathname.endsWith("/view"))
      return Response.json({
        code: 0,
        data: { pages: [{ page: 1, duration: 180 }] },
      });
    throw new Error("Unexpected " + url);
  };
  try {
    const response = await bilibili.fetch(
      new Request("http://localhost/api/bilibili-search?keyword=Test"),
      { cache, waitUntil() {} },
    );
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.source, "bilibili");
    assert.ok(result.items.some((item) => item.bvid === laterPageId));
    for (const [keyword, pages] of pagesByKeyword) {
      assert.ok(pages.includes(1) && pages.includes(2), keyword);
      assert.ok(
        pages.every((page) => page >= 1 && page <= 5),
        keyword,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
