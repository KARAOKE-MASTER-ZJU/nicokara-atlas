import test from "node:test";
import assert from "node:assert/strict";
import { createBilibiliClient } from "@atlas/bilibili";
import {
  resolveSubscriptionInfo,
  refreshSubscriptionInfo,
  refreshPendingSubscriptionInfo,
} from "../../dist/domains/schedules/subscription-info.js";

const { readSourcePage } = createBilibiliClient();
test("persisted source lookup survives worker restart and processes paused subscriptions too", async () => {
  const task = {
    id: "saved",
    enabled: false,
    config: { input: "123", sourceInfoPending: true },
  };
  let refreshed;
  const pool = {
    query: async (sql) => {
      assert.match(sql, /sourceInfoPending/);
      assert.doesNotMatch(sql, /AND enabled/);
      return { rows: [task] };
    },
  };
  assert.equal(
    await refreshPendingSubscriptionInfo(pool, {
      refreshInfo: async (_pool, row) => {
        refreshed = row;
      },
    }),
    true,
  );
  assert.equal(refreshed, task);
  assert.equal(
    await refreshPendingSubscriptionInfo({ query: async () => ({ rows: [] }) }),
    false,
  );
});
const policy = { run: async (operation) => operation() };
const request = (kind, input) => ({ kind, input, metadata: true });
const nav = {
  code: -101,
  data: {
    wbi_img: {
      img_url: "https://i.example/" + "a".repeat(32) + ".png",
      sub_url: "https://i.example/" + "b".repeat(32) + ".png",
    },
  },
};

test("UP subscriptions resolve UID and space links using the owner of the public uploads", async () => {
  for (const input of ["123", "https://space.bilibili.com/123/upload/video"]) {
    const calls = [];
    const info = await resolveSubscriptionInfo(input, {
      read: (req) =>
        readSourcePage(req, {
          policy,
          fetcher: async (url) => {
            calls.push(url);
            return Response.json(
              url.includes("/nav?")
                ? nav
                : {
                    code: 0,
                    data: {
                      list: {
                        vlist: [
                          {
                            bvid: "BV1fpv6BaEHD",
                            mid: 123,
                            author: "Test UP",
                            title: "普通投稿",
                          },
                        ],
                      },
                      page: { count: 42 },
                    },
                  },
            );
          },
        }),
    });
    assert.equal(info.title, "Test UP 的全部视频");
    assert.equal(info.ownerId, "123");
    assert.equal(info.ownerName, "Test UP");
    assert.equal(info.kind, "uploader");
    assert.equal(info.count, 42);
    assert.equal(calls.length, 2);
  }
});

test("empty UP subscriptions retain their UID and a previously resolved owner name", async () => {
  const response = await readSourcePage(request("uploader", "123"), {
    policy,
    fetcher: async (url) =>
      Response.json(
        url.includes("/nav?")
          ? nav
          : { code: 0, data: { list: { vlist: [] }, page: { count: 0 } } },
      ),
  });
  assert.equal(response.status, 200);
  const { sourceInfo } = response.body;
  assert.equal(sourceInfo.title, "UID 123 的全部视频");
  assert.equal(sourceInfo.count, 0);
  assert.equal(sourceInfo.ownerId, "123");
  const writes = [];
  await refreshSubscriptionInfo(
    { query: async (...args) => writes.push(args) },
    {
      id: "up",
      config: {
        input: "123",
        sourceInfo: { ownerId: "123", ownerName: "Known UP" },
      },
    },
    { resolveInfo: async () => sourceInfo },
  );
  const saved = JSON.parse(writes[0][1][1]);
  assert.equal(saved.ownerName, "Known UP");
  assert.equal(saved.title, "Known UP 的全部视频");
});

test("UP metadata tolerates a failed optional owner lookup but rejects malformed or blocked lists", async () => {
  for (const ownerResponse of [
    { code: -404, message: "deleted member" },
    { code: 0, data: { owner: { mid: 999, name: "Wrong UP" } } },
  ]) {
    const response = await readSourcePage(request("uploader", "123"), {
      policy,
      fetcher: async (url) =>
        Response.json(
          url.includes("/nav?")
            ? nav
            : url.includes("/view?")
              ? ownerResponse
              : {
                  code: 0,
                  data: {
                    list: {
                      vlist: [
                        { bvid: "BV1fpv6BaEHD", mid: 999, author: "Wrong UP" },
                      ],
                    },
                    page: { count: 1 },
                  },
                },
        ),
    });
    assert.equal(response.status, 200);
    const { sourceInfo } = response.body;
    assert.equal(sourceInfo.ownerName, "");
    assert.equal(sourceInfo.ownerId, "123");
  }
  for (const body of [
    { code: 0, data: { page: { count: 42 } } },
    { code: -352, message: "blocked" },
    { code: 0, data: { v_voucher: "challenge" } },
  ]) {
    const response = await readSourcePage(request("uploader", "123"), {
      policy,
      fetcher: async (url) => Response.json(url.includes("/nav?") ? nav : body),
    });
    assert.equal(response.status, 502);
    const result = response.body;
    assert.equal(result.retryable, true);
    assert.equal(result.sourceInfo, undefined);
  }
});
test("season name and owner are resolved without assigning a different video owner", async () => {
  const response = await readSourcePage(
    request("season", "https://space.bilibili.com/123/lists/456?type=season"),
    {
      policy,
      fetcher: async (url) =>
        Response.json({
          code: 0,
          data: url.includes("/view?")
            ? { owner: { mid: 123, name: "Test UP" } }
            : {
                meta: { name: "Collection", mid: 123 },
                archives: [{ bvid: "BV1fpv6BaEHD" }],
                page: { total: 42 },
              },
        }),
    },
  );
  const { sourceInfo } = response.body;
  assert.equal(sourceInfo.title, "Collection");
  assert.equal(sourceInfo.ownerName, "Test UP");
  assert.equal(sourceInfo.ownerId, "123");
  assert.equal(sourceInfo.count, 42);
  const other = await readSourcePage(
    request("season", "https://space.bilibili.com/123/lists/456?type=season"),
    {
      policy,
      fetcher: async (url) =>
        Response.json({
          code: 0,
          data: url.includes("/view?")
            ? { owner: { mid: 999, name: "Wrong UP" } }
            : {
                meta: { name: "Collection" },
                archives: [{ bvid: "BV1fpv6BaEHD" }],
                page: { total: 1 },
              },
        }),
    },
  );
  assert.equal(other.body.sourceInfo.ownerName, "");
});
test("optional owner lookup rejection does not discard valid collection metadata", async () => {
  const response = await readSourcePage(
    request("season", "https://space.bilibili.com/123/lists/456?type=season"),
    {
      policy,
      fetcher: async (url) =>
        Response.json(
          url.includes("/view?")
            ? { code: -352, message: "temporary verification" }
            : {
                code: 0,
                data: {
                  meta: { name: "Collection", mid: 123 },
                  archives: [{ bvid: "BV1fpv6BaEHD" }],
                  page: { total: 42 },
                },
              },
        ),
    },
  );
  assert.equal(response.status, 200);
  const { sourceInfo } = response.body;
  assert.equal(sourceInfo.title, "Collection");
  assert.equal(sourceInfo.count, 42);
  assert.equal(sourceInfo.ownerId, "123");
  assert.equal(sourceInfo.ownerName, "");
  const writes = [];
  await refreshSubscriptionInfo(
    { query: async (...args) => writes.push(args) },
    {
      id: "sub",
      config: {
        input: "original",
        sourceInfo: { ownerId: "123", ownerName: "Known UP" },
      },
    },
    { resolveInfo: async () => sourceInfo },
  );
  assert.equal(JSON.parse(writes[0][1][1]).ownerName, "Known UP");
  assert.match(writes[0][0], /config-'sourceInfoError'-'sourceUnavailable'/);
});
test("metadata resolver respects caller cancellation without imposing a deadline on policy waits", async () => {
  const controller = new AbortController(),
    original = AbortSignal.timeout;
  AbortSignal.timeout = () => {
    throw Error("A whole-operation deadline would cut off policy cooldowns");
  };
  try {
    const input = "https://space.bilibili.com/123/lists/456?type=season";
    const info = await resolveSubscriptionInfo(input, {
      read: async () => ({
        status: 200,
        body: { sourceInfo: { title: "Collection" } },
      }),
    });
    assert.equal(info.title, "Collection");
    await assert.rejects(
      resolveSubscriptionInfo(input, {
        signal: controller.signal,
        read: async (req) => {
          controller.abort();
          req.signal.throwIfAborted();
        },
      }),
      { name: "AbortError" },
    );
  } finally {
    AbortSignal.timeout = original;
  }
});
test("favorite uses collection upper and series uses its own metadata", async () => {
  const favorite = await readSourcePage(
    request("favorite", "https://space.bilibili.com/123/favlist?fid=456"),
    {
      policy,
      fetcher: async () =>
        Response.json({
          code: 0,
          data: {
            info: {
              title: "Fav",
              media_count: 0,
              upper: { mid: 123, name: "UP" },
            },
            medias: [],
          },
        }),
    },
  );
  assert.equal(favorite.body.sourceInfo.ownerName, "UP");
  const series = await readSourcePage(
    request("series", "https://space.bilibili.com/123/lists/456?type=series"),
    {
      policy,
      fetcher: async (url) =>
        Response.json({
          code: 0,
          data: url.includes("/series/series?")
            ? { meta: { name: "Series", mid: 123 } }
            : { archives: [], page: { total: 0 } },
        }),
    },
  );
  assert.equal(series.body.sourceInfo.title, "Series");
});
test("failed metadata never invents a title and save resolver does not trust client metadata", async () => {
  await assert.rejects(
    resolveSubscriptionInfo("https://space.bilibili.com/123/favlist?fid=456", {
      read: async () => ({ status: 502, body: { message: "private" } }),
    }),
    /private/,
  );
  const calls = [];
  const result = await refreshSubscriptionInfo(
    { query: async (...args) => calls.push(args) },
    { id: "test", config: { input: "https://evil.example" } },
  );
  assert(result.error);
  assert.equal(calls.length, 1);
  assert(calls[0][0].includes("sourceInfoError"));
});

test("missing collection stops its subscription, while a missing member video does not", async () => {
  const input = "https://space.bilibili.com/123/lists/456?type=season";
  const missing = Object.assign(Error("合集不存在或已删除"), {
    code: "SOURCE_NOT_FOUND",
    upstreamCode: -404,
    retryable: false,
  });
  await assert.rejects(
    resolveSubscriptionInfo(input, {
      read: async () => ({
        status: 410,
        body: {
          message: missing.message,
          code: missing.code,
          retryable: false,
          upstreamCode: -404,
        },
      }),
    }),
    (error) => error.code === "SOURCE_NOT_FOUND" && error.retryable === false,
  );
  const calls = [];
  const result = await refreshSubscriptionInfo(
    {
      query: async (...args) => {
        calls.push(args);
        return { rows: [] };
      },
    },
    { id: "deleted", config: { input } },
    {
      resolveInfo: async () => {
        throw missing;
      },
    },
  );
  assert.equal(result.code, "SOURCE_NOT_FOUND");
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /enabled=false,requested=false/);
  assert.match(calls[0][0], /config->>'input'=\$4/);
  assert.equal(calls[0][1][3], input);
  const response = await readSourcePage(request("season", input), {
    policy,
    fetcher: async (url) =>
      Response.json(
        url.includes("/view?")
          ? { code: -404, message: "member gone" }
          : {
              code: 0,
              data: {
                meta: { name: "Existing collection", mid: 123 },
                archives: [{ bvid: "BV1fpv6BaEHD" }],
                page: { total: 1 },
              },
            },
      ),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.sourceInfo.title, "Existing collection");
});
