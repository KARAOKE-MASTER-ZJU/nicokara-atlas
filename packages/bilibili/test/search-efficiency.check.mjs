import test from "node:test";
import assert from "node:assert/strict";
import {
  BilibiliRequestPolicy,
  createBilibiliClient,
  createSearchCache,
  fetchUpstream,
} from "@atlas/bilibili";
import { withVisitor } from "../../../tests/helpers/bilibili-visitor.mjs";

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

const collection = { bvid: "BVshared", title: "精选合集", tag: "ニコカラ" };

// 缓存键名属于内部命名：测试只关心"这条视频的元数据在不在缓存里"
const metadataKeys = (storage) =>
  [...storage.keys()].filter((key) => key.startsWith("video-metadata-"));

function searchClient(view, candidates = () => [collection]) {
  const storage = new Map(),
    cache = createSearchCache(),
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
          result: candidates(song),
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
          cache,
          waitUntil(promise) {
            promise.catch(() => {});
          },
        },
      );
      return await response.json();
    } finally {
      globalThis.fetch = original;
    }
  };
  return {
    storage,
    details,
    search,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test("same video in different song searches reuses metadata without replacing search fields", async () => {
  const { storage, details, search } = searchClient(
    () =>
      Response.json({
        code: 0,
        data: {
          owner: { mid: 123 },
          pages: [
            { page: 1, part: "First", duration: 200 },
            { page: 2, part: "Second", duration: 220 },
          ],
        },
      }),
    (song) => [
      {
        ...collection,
        title: song === "First" ? "精选合集（上）" : "精选合集（下）",
      },
    ],
  );
  const [first] = (await search("First")).items;
  const [second] = (await search("Second")).items;
  assert.equal(details.length, 1);
  assert.equal(details[0].searchParams.get("bvid"), "BVshared");
  assert.equal(first.title, "精选合集（上）");
  assert.equal(second.title, "精选合集（下）");
  assert.deepEqual(second.parts, first.parts);
  const [cached] = metadataKeys(storage);
  storage.get(cached).expires = 0;
  await search("Second", { refresh: true });
  assert.equal(details.length, 2);
});

test("failed video metadata is not cached and cancellation is not swallowed", async () => {
  let respond = () => new Response("", { status: 503 });
  const { storage, details, search } = searchClient((...args) =>
    respond(...args),
  );
  const [failed] = (await search("Failed")).items;
  assert.equal(failed.metadataComplete, false);
  assert.deepEqual(failed.parts, []);
  await search("Failed", { refresh: true });
  assert.equal(details.length, 2);
  assert.deepEqual(metadataKeys(storage), []);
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
    const [result] = (await search("Partial", { refresh: true })).items;
    assert.equal(result.metadataComplete, false);
    assert.deepEqual(result.parts, []);
    assert.deepEqual(metadataKeys(storage), []);
  }
});

test("a rejected collection detail stops further reads and leaves the full search available to retry", async () => {
  const ids = ["BVfirst", "BVsecond", "BVthird"];
  let refused = true;
  const { search, details, advance } = searchClient(
    () =>
      refused
        ? new Response(null, { status: 429 })
        : Response.json({
            code: 0,
            data: {
              pages: [
                { page: 1, part: "Song", duration: 180 },
                { page: 2, part: "Other", duration: 120 },
              ],
            },
          }),
    () => ids.map((bvid) => ({ ...collection, bvid })),
  );
  const partial = await search("Song");
  assert.deepEqual(
    details.map((url) => url.searchParams.get("bvid")),
    [ids[0]],
  );
  assert.equal(partial.incomplete, true);
  assert.deepEqual(partial.failedBvids, ids);
  assert.deepEqual(
    partial.items.map((item) => item.metadataComplete),
    [false, false, false],
  );

  refused = false;
  const paused = await search("Song");
  assert.equal(paused.incomplete, true);
  assert.deepEqual(paused.failedBvids, ids);
  assert.equal(details.length, 1);
  advance(10_000);
  const retried = await search("Song");
  assert.deepEqual(
    retried.items.map((item) => item.bvid),
    ids,
  );
  assert.ok(retried.items.every((item) => item.metadataComplete));
  assert.equal(retried.incomplete, undefined);
});
