import { serializeSearchJson } from "../../dist/infra/bilibili/storage.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  searchBilibili,
  initializeSearchRuntime,
} from "../../dist/infra/bilibili/runtime.js";
test("PostgreSQL cache serialization removes NUL and repairs lone surrogates without changing valid text", () => {
  const data = {
    rows: [
      {
        description: "before\0after",
        title: "日本語😀",
        literal: "\\u0000",
        broken: "\ud800",
      },
    ],
  };
  const result = JSON.parse(serializeSearchJson(data));
  assert.deepEqual(result.rows[0], {
    description: "beforeafter",
    title: "日本語😀",
    literal: "\\u0000",
    broken: "�",
  });
  assert.equal(data.rows[0].description, "before\0after");
});
test("search with NUL in an upstream description completes through PostgreSQL storage", async () => {
  const originalFetch = globalThis.fetch,
    cache = new Map();
  let writes = 0;
  const pool = {
    async query(sql, args) {
      if (sql.startsWith("SELECT data FROM search_request_cache"))
        return {
          rows: cache.has(args[0]) ? [{ data: cache.get(args[0]) }] : [],
        };
      if (sql.startsWith("INSERT INTO search_request_cache")) {
        const value = JSON.parse(args[1]);
        assert.ok(!JSON.stringify(value).includes("\\u0000"));
        cache.set(args[0], value);
        writes++;
      }
      if (sql.startsWith("DELETE FROM search_request_cache"))
        cache.delete(args[0]);
      return { rows: [] };
    },
  };
  await initializeSearchRuntime(pool, { sleep: async () => {} });
  globalThis.fetch = async (value) => {
    const url = new URL(value);
    if (url.pathname === "/")
      return new Response("", { headers: { "set-cookie": "buvid3=test" } });
    if (url.pathname.endsWith("/spi"))
      return Response.json({ code: 0, data: { b_3: "test", b_4: "test" } });
    if (url.pathname.endsWith("/view"))
      return Response.json({
        code: 0,
        data: { pages: [{ page: 1, part: "On Vocal", duration: 200 }] },
      });
    return Response.json({
      code: 0,
      data: {
        result: [
          {
            bvid: "BVtest",
            title: "【ニコカラ】Moonrise Belief",
            description: "bad\0description",
            tag: "ニコカラ",
          },
        ],
        numPages: 1,
      },
    });
  };
  try {
    const response = await searchBilibili(
      { keyword: "Moonrise Belief" },
      {
        waitUntil(p) {
          p.catch(() => {});
        },
      },
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.items.length, 1);
    assert.ok(writes >= 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
