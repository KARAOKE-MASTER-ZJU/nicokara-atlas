import test from "node:test";
import assert from "node:assert/strict";
import { createBilibiliClient, fetchUpstream } from "@atlas/bilibili";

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

test("same video in different song searches reuses metadata without replacing search fields", async () => {
  const original = globalThis.fetch,
    storage = new Map();
  let calls = 0;
  const { enrichSearchCandidate } = createBilibiliClient({
    storage: {
      get: async (key) => storage.get(key),
      put: async (key, data) => storage.set(key, data),
      delete: async (key) => storage.delete(key),
    },
  });
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      code: 0,
      data: {
        owner: { mid: 123 },
        pages: [{ page: 1, part: "On Vocal", duration: 200 }],
      },
    });
  };
  try {
    const first = await enrichSearchCandidate({
      bvid: "BVshared",
      title: "First",
      videoWeight: 10,
    });
    const second = await enrichSearchCandidate({
      bvid: "BVshared",
      title: "Second",
      videoWeight: 20,
    });
    assert.equal(calls, 1);
    assert.equal(second.title, "Second");
    assert.equal(second.videoWeight, 20);
    assert.deepEqual(second.parts, first.parts);
    storage.get("video-metadata-v1:BVshared").expires = 0;
    await enrichSearchCandidate({ bvid: "BVshared" });
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("failed video metadata is not cached and cancellation is not swallowed", async () => {
  const original = globalThis.fetch,
    storage = new Map();
  let calls = 0;
  const { enrichSearchCandidate } = createBilibiliClient({
    storage: {
      get: async (key) => storage.get(key),
      put: async (key, data) => storage.set(key, data),
      delete: async (key) => storage.delete(key),
    },
  });
  globalThis.fetch = async () => {
    calls++;
    return new Response("", { status: 503 });
  };
  try {
    const item = { bvid: "BVfailed", duration: "3:00" };
    const failed = await enrichSearchCandidate(item);
    assert.equal(failed.metadataComplete, false);
    assert.deepEqual(failed.parts, []);
    await enrichSearchCandidate(item);
    assert.equal(calls, 2);
    assert.equal(storage.size, 0);
    const controller = new AbortController();
    globalThis.fetch = async () => {
      controller.abort();
      throw controller.signal.reason;
    };
    await assert.rejects(enrichSearchCandidate(item, "", controller.signal), {
      name: "AbortError",
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("empty, truncated or duplicate page directories are incomplete and not cached", async () => {
  const original = globalThis.fetch,
    storage = new Map();
  const { enrichSearchCandidate } = createBilibiliClient({
    storage: {
      get: async (key) => storage.get(key),
      put: async (key, data) => storage.set(key, data),
      delete: async (key) => storage.delete(key),
    },
  });
  try {
    for (const data of [
      { pages: [] },
      { videos: 20, pages: [{ page: 1, duration: 180 }] },
      { pages: [{ page: 1 }, { page: 1 }] },
    ]) {
      globalThis.fetch = async () => Response.json({ code: 0, data });
      const result = await enrichSearchCandidate({ bvid: "BVpartial" });
      assert.equal(result.metadataComplete, false);
      assert.deepEqual(result.parts, []);
      assert.equal(storage.size, 0);
    }
  } finally {
    globalThis.fetch = original;
  }
});
