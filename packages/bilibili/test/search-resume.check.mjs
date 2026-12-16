import test from "node:test";
import assert from "node:assert/strict";
import { BilibiliRequestPolicy, createBilibiliClient } from "@atlas/bilibili";
import { withVisitor } from "../../../tests/helpers/bilibili-visitor.mjs";
test("voucher is failure, successful pages persist and resume, only complete results are cached", async () => {
  const originalFetch = globalThis.fetch;
  const storage = new Map(),
    calls = [];
  let reject = true,
    clock = 1000;
  const policy = new BilibiliRequestPolicy({
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const store = {
    get: async (key) => storage.get(key),
    put: async (key, value) => {
      storage.set(key, value);
    },
    delete: async (key) => {
      storage.delete(key);
    },
  };
  const client = createBilibiliClient({ policy, storage: store });
  const cache = { match: async () => null, put: async () => {} };
  globalThis.fetch = withVisitor(async (value) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/view"))
      return Response.json({
        code: 0,
        data: { pages: [{ page: 1, part: "On Vocal", duration: 200 }] },
      });
    assert.equal(url.pathname, "/x/web-interface/search/type");
    assert.equal(url.searchParams.has("w_rid"), false);
    assert.equal(url.searchParams.get("order"), "stow");
    assert.equal(url.searchParams.get("page_size"), "20");
    const page = Number(url.searchParams.get("page")),
      keyword = url.searchParams.get("keyword");
    calls.push({ keyword, page });
    if (keyword.endsWith("纯k投屏") && page === 2 && reject)
      return Response.json({ code: 0, data: { v_voucher: "voucher_test" } });
    return Response.json({
      code: 0,
      data: {
        result:
          keyword.endsWith("纯k投屏") && page === 1
            ? [{ bvid: "BVtest", title: "Resume カラオケ", tag: "カラオケ" }]
            : [],
      },
    });
  });
  const request = () =>
    new Request("http://localhost/api/bilibili-search?keyword=Resume");
  // 缓存键名属于内部命名：这里只关心"翻到第几页记下来了，半截结果没被缓存"
  const storedWithPrefix = (prefix) =>
    [...storage.keys()].filter((key) => key.startsWith(prefix));
  const io = {
    cache,
    waitUntil(p) {
      p.catch(() => {});
    },
  };
  try {
    const failed = await client.fetch(request(), io);
    const body = await failed.json();
    assert.equal(failed.status, 502);
    assert.equal(body.searchRejected, true);
    const pages = storedWithPrefix("pages-");
    assert.equal(pages.length, 1);
    assert.equal(storage.get(pages[0]).page, 2);
    assert.deepEqual(storedWithPrefix("result-"), []);
    reject = false;
    const before = calls.length;
    const paused = await client.fetch(request(), io);
    assert.equal((await paused.json()).searchRejected, true);
    assert.equal(calls.length, before);
    clock += 10_000;
    const response = await client.fetch(request(), io);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).items.length, 1);
    assert.equal(calls[before].page, 2);
    const total = calls.length;
    assert.equal((await client.fetch(request(), io)).status, 200);
    assert.equal(calls.length, total);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
