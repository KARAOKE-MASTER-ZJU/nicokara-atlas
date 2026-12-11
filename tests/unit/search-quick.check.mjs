import test from "node:test";
import assert from "node:assert/strict";
import { BilibiliRequestPolicy, createBilibiliClient } from "@atlas/bilibili";

// 设计要求：「为这首歌找资源」要在几秒内出结果，并且尽量少打 B 站搜索（风控）。
// 所以快速搜索只发两个搜索请求（两个常用后缀各第 1 页），也不逐个读视频详情；
// 这里断言请求数，是因为请求数本身就是这条要求。
test("快速搜索只搜两个常用后缀的第 1 页，不读视频详情，结果照常返回", async () => {
  const originalFetch = globalThis.fetch;
  const searches = [],
    details = [];
  let clock = 1000;
  const policy = new BilibiliRequestPolicy({
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const storage = new Map();
  const client = createBilibiliClient({
    policy,
    storage: {
      get: async (key) => storage.get(key),
      put: async (key, value) => void storage.set(key, value),
      delete: async (key) => void storage.delete(key),
    },
  });
  globalThis.fetch = async (value) => {
    const url = new URL(value);
    if (url.pathname === "/")
      return new Response("", { headers: { "set-cookie": "buvid3=test" } });
    if (url.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_3: "test", b_4: "four" } });
    if (url.pathname.includes("/view")) {
      details.push(url.href);
      return Response.json({ code: 0, data: { pages: [] } });
    }
    const keyword = url.searchParams.get("keyword");
    searches.push([keyword, Number(url.searchParams.get("page"))]);
    return Response.json({
      code: 0,
      data: {
        numPages: 9,
        result: [
          {
            bvid: "BV1" + searches.length.toString().padStart(9, "0"),
            title: "Palette ニコカラ",
            tag: "ニコカラ",
            author: "UP",
          },
        ],
      },
    });
  };
  try {
    const response = await client.fetch(
      new Request(
        "http://localhost/api/bilibili-search?keyword=Palette&quick=1",
      ),
      {
        cache: { match: async () => null, put: async () => {} },
        waitUntil() {},
      },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.items.length, 2);
    assert.deepEqual(searches, [
      ["Palette 纯k投屏", 1],
      ["Palette ニコカラ", 1],
    ]);
    assert.deepEqual(details, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
