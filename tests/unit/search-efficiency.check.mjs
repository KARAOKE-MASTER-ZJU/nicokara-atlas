import test from "node:test";
import assert from "node:assert/strict";
import {
  BilibiliRequestPolicy,
  createBilibiliClient,
  fetchUpstream,
} from "@atlas/bilibili";
import { withVisitor } from "../helpers/bilibili-visitor.mjs";

test("stalled upstream requests time out and caller cancellation is preserved", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, { signal }) =>
    new Promise((resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(fetchUpstream("https://example.invalid", {}, 20), {
      name: "TimeoutError",
    });
    const controller = new AbortController();
    const request = fetchUpstream(
      "https://example.invalid",
      { signal: controller.signal },
      1000,
    );
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
  } finally {
    clearInterval(keepAlive);
    globalThis.fetch = original;
  }
});

// 搜索结果里的每条候选都会补读视频详情（分 P 和时长），这里经由完整搜索来测。
function searchClient(view) {
  const storage = new Map(),
    details = [];
  let clock = 1000;
  const client = createBilibiliClient({
    policy: new BilibiliRequestPolicy({
      now: () => clock,
      random: () => 0,
      sleep: async (ms) => {
        clock += ms;
      },
    }),
    storage: {
      get: async (key) => storage.get(key),
      put: async (key, data) => void storage.set(key, data),
      delete: async (key) => void storage.delete(key),
    },
  });
  const upstream = withVisitor(async (raw, init) => {
    const url = new URL(raw);
    if (url.pathname === "/x/web-interface/search/type") {
      const song = url.searchParams.get("keyword").split(" ")[0];
      return Response.json({
        code: 0,
        data: {
          numPages: 1,
          result: [
            { bvid: "BVshared", title: song + " ニコカラ", tag: "ニコカラ" },
          ],
        },
      });
    }
    assert.equal(url.pathname, "/x/web-interface/wbi/view");
    details.push(url);
    return view(url, init);
  });
  const search = async (keyword, { refresh = false, signal } = {}) => {
    const original = globalThis.fetch;
    globalThis.fetch = upstream;
    try {
      const response = await client.fetch(
        new Request(
          "http://localhost/api/bilibili-search?keyword=" +
            encodeURIComponent(keyword) +
            (refresh ? "&refresh=1" : ""),
          { signal },
        ),
        {
          cache: { match: async () => null, put: async () => {} },
          waitUntil(promise) {
            promise.catch(() => {});
          },
        },
      );
      return (await response.json()).items[0];
    } finally {
      globalThis.fetch = original;
    }
  };
  return { storage, details, search };
}

test("same video in different song searches reuses metadata without replacing search fields", async () => {
  const { storage, details, search } = searchClient(() =>
    Response.json({
      code: 0,
      data: {
        owner: { mid: 123 },
        pages: [{ page: 1, part: "On Vocal", duration: 200 }],
      },
    }),
  );
  const first = await search("First");
  const second = await search("Second");
  assert.equal(details.length, 1);
  assert.equal(details[0].searchParams.get("bvid"), "BVshared");
  assert.equal(first.title, "First ニコカラ");
  assert.equal(second.title, "Second ニコカラ");
  assert.deepEqual(second.parts, first.parts);
  storage.get("video-metadata-v1:BVshared").expires = 0;
  await search("Second", { refresh: true });
  assert.equal(details.length, 2);
});

test("failed video metadata is not cached and cancellation is not swallowed", async () => {
  let respond = () => new Response("", { status: 503 });
  const { storage, details, search } = searchClient((...args) =>
    respond(...args),
  );
  const failed = await search("Failed");
  assert.equal(failed.metadataComplete, false);
  assert.deepEqual(failed.parts, []);
  await search("Failed", { refresh: true });
  assert.equal(details.length, 2);
  assert.equal(storage.has("video-metadata-v1:BVshared"), false);
  const controller = new AbortController();
  respond = () => {
    controller.abort();
    throw controller.signal.reason;
  };
  await assert.rejects(
    search("Failed", { refresh: true, signal: controller.signal }),
    { name: "AbortError" },
  );
});

test("empty, truncated or duplicate page directories are incomplete and not cached", async () => {
  let data;
  const { storage, search } = searchClient(() =>
    Response.json({ code: 0, data }),
  );
  for (data of [
    { pages: [] },
    { videos: 20, pages: [{ page: 1, duration: 180 }] },
    { pages: [{ page: 1 }, { page: 1 }] },
  ]) {
    const result = await search("Partial", { refresh: true });
    assert.equal(result.metadataComplete, false);
    assert.deepEqual(result.parts, []);
    assert.equal(storage.has("video-metadata-v1:BVshared"), false);
  }
});
