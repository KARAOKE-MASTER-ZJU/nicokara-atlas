import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveSearchPolicy, createBilibiliClient } from "@atlas/bilibili";

test("collection prefilter caps extra detail calls and partial retries reuse search pages and good metadata", async () => {
  const original = globalThis.fetch,
    storage = new Map();
  const details = new Map(),
    pages = [];
  let reject = true,
    clock = 1000,
    cached = 0;
  const store = {
    get: async (key) => storage.get(key),
    put: async (key, value) => storage.set(key, value),
    delete: async (key) => storage.delete(key),
  };
  const policy = new AdaptiveSearchPolicy({
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const client = createBilibiliClient({ policy, storage: store });
  const cache = {
    match: async () => null,
    put: async () => {
      cached++;
    },
  };
  globalThis.fetch = async (value) => {
    const url = new URL(value);
    if (url.pathname === "/") return new Response("");
    if (url.pathname.endsWith("/spi"))
      return Response.json({ code: 0, data: { b_3: "test", b_4: "test" } });
    if (url.pathname.endsWith("/type")) {
      pages.push(url);
      return Response.json({
        code: 0,
        data: {
          numPages: 1,
          result: [
            { bvid: "BVdirect", title: "Target ニコカラ" },
            ...Array.from({ length: 25 }, (_, i) => ({
              bvid: "BVcollection" + i,
              title: "【ニコカラ】全曲合集",
              favorites: 25 - i,
            })),
            { bvid: "BVnoise", title: "歌曲合集" },
            { bvid: "BVordinary", title: "【ニコカラ】Unrelated song" },
          ],
        },
      });
    }
    const id = url.searchParams.get("bvid");
    details.set(id, (details.get(id) || 0) + 1);
    if (id === "BVdirect" && reject) return new Response("", { status: 503 });
    return Response.json({
      code: 0,
      data: {
        videos: 20,
        pages: Array.from({ length: 20 }, (_, i) => ({
          page: i + 1,
          part: i ? "Other" : "Target",
          duration: 180,
        })),
      },
    });
  };
  const pending = [],
    io = { cache, waitUntil: (p) => pending.push(p) },
    request = () =>
      new Request("http://test/api/bilibili-search?keyword=Target");
  try {
    const partial = await (await client.fetch(request(), io)).json();
    assert.equal(partial.incomplete, true);
    assert.equal(partial.items.length, 21);
    assert.equal(details.size, 21);
    assert.equal(pages.length, 5);
    assert.ok(
      pages.every(
        (url) =>
          url.searchParams.get("order") === "stow" &&
          url.searchParams.get("page") === "1",
      ),
    );
    assert.equal(cached, 0);
    assert.equal(storage.has("result-v7-attribution:Target"), false);
    assert.ok(storage.has("pages-v7-attribution:Target"));
    assert.deepEqual(
      partial.items.find((i) => i.bvid === "BVdirect").parts,
      [],
    );
    reject = false;
    const complete = await (await client.fetch(request(), io)).json();
    await Promise.all(pending);
    assert.equal(complete.incomplete, undefined);
    assert.equal(pages.length, 5);
    assert.equal(details.get("BVdirect"), 2);
    assert.ok(
      [...details]
        .filter(([id]) => id !== "BVdirect")
        .every(([, count]) => count === 1),
    );
    assert.equal(storage.has("pages-v7-attribution:Target"), false);
    assert.ok(storage.has("result-v7-attribution:Target"));
    assert.equal(cached, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("an unrelated collection does not stop the existing spelling-variant search", async () => {
  const original = globalThis.fetch,
    storage = new Map(),
    queries = new Set();
  let clock = 0;
  const store = {
    get: async (key) => storage.get(key),
    put: async (key, value) => storage.set(key, value),
    delete: async (key) => storage.delete(key),
  };
  const policy = new AdaptiveSearchPolicy({
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const client = createBilibiliClient({ policy, storage: store });
  const cache = { match: async () => null, put: async () => {} };
  globalThis.fetch = async (value) => {
    const url = new URL(value);
    if (url.pathname === "/") return new Response("");
    if (url.pathname.endsWith("/spi"))
      return Response.json({ code: 0, data: { b_3: "test", b_4: "test" } });
    if (url.pathname.endsWith("/type")) {
      queries.add(url.searchParams.get("keyword"));
      return Response.json({
        code: 0,
        data: {
          numPages: 1,
          result: [{ bvid: "BVunrelated", title: "【ニコカラ】全曲合集" }],
        },
      });
    }
    return Response.json({
      code: 0,
      data: { pages: [{ page: 1, part: "Unrelated", duration: 180 }] },
    });
  };
  try {
    const result = await (
      await client.fetch(
        new Request(
          "http://test/api/bilibili-search?keyword=" +
            encodeURIComponent("ムーン"),
        ),
        { cache, waitUntil() {} },
      )
    ).json();
    assert.deepEqual(result.items, []);
    assert.equal(queries.size, 15);
  } finally {
    globalThis.fetch = original;
  }
});
