import test from "node:test";
import assert from "node:assert/strict";
import {
  createBilibiliClient,
  detectImportSource,
  parseImportSource,
  signSourceQuery,
} from "@atlas/bilibili";
import { planSourceImport } from "@atlas/shared/rules/new-resource-rules";
const { readCollection, readSourcePage } = createBilibiliClient();

const bvid = "BV1fpv6BaEHD";
const policy = {
  run: async (operation, signal) => {
    signal.throwIfAborted();
    return operation();
  },
};

test("links automatically identify source and ambiguous collections are rejected", () => {
  for (const [input, kind] of [
    ["https://www.bilibili.com/video/BV1fpv6BaEHD/?p=2", "video"],
    ["https://space.bilibili.com/123/upload/video", "uploader"],
    ["123", "uploader"],
    ["https://space.bilibili.com/123/lists/456?type=season", "season"],
    ["https://space.bilibili.com/123/lists/456?type=series", "series"],
    ["https://space.bilibili.com/123/channel/seriesdetail?sid=456", "series"],
    [
      "https://space.bilibili.com/123/channel/collectiondetail?sid=456&type=season",
      "season",
    ],
    [
      "https://space.bilibili.com/123/channel/collectiondetail?sid=456",
      "season",
    ],
    ["https://space.bilibili.com/123/favlist?fid=789", "favorite"],
    ["https://www.bilibili.com/medialist/detail/ml789", "favorite"],
  ])
    assert.equal(detectImportSource(input).kind, kind);
  assert.throws(() =>
    detectImportSource("https://space.bilibili.com/123/lists/456"),
  );
  assert.throws(() =>
    detectImportSource("https://bilibili.com.evil.test/video/BV1fpv6BaEHD/"),
  );
});

test("source input accepts UID and current/legacy collection and favorite links, rejects foreign URLs", () => {
  assert.deepEqual(parseImportSource("uploader", "123"), { mid: "123" });
  assert.deepEqual(
    parseImportSource(
      "uploader",
      "https://space.bilibili.com/123/upload/video",
    ),
    { mid: "123" },
  );
  assert.deepEqual(
    parseImportSource(
      "season",
      "https://space.bilibili.com/123/lists/456?type=season",
    ),
    { mid: "123", season_id: "456" },
  );
  assert.deepEqual(
    parseImportSource(
      "series",
      "https://space.bilibili.com/123/channel/seriesdetail?sid=456",
    ),
    { mid: "123", series_id: "456" },
  );
  assert.deepEqual(
    parseImportSource(
      "favorite",
      "https://space.bilibili.com/123/favlist?fid=789",
    ),
    { media_id: "789" },
  );
  assert.deepEqual(parseImportSource("favorite", "789"), { media_id: "789" });
  assert.throws(() =>
    parseImportSource("uploader", "https://bilibili.com.evil.test/123"),
  );
  assert.throws(() => parseImportSource("season", "456"));
});

test("UP video pages use signed parameters and an anonymous nav response", async () => {
  const urls = [];
  const response = await readSourcePage(
    { kind: "uploader", input: "123", page: 2 },
    {
      policy,
      fetcher: async (url) => {
        urls.push(url);
        return Response.json(
          url.includes("/nav?")
            ? {
                code: -101,
                data: {
                  wbi_img: {
                    img_url: "https://i.example/" + "a".repeat(32) + ".png",
                    sub_url: "https://i.example/" + "b".repeat(32) + ".png",
                  },
                },
              }
            : {
                code: 0,
                data: {
                  list: { vlist: [{ bvid, title: "video" }] },
                  page: { count: 31 },
                },
              },
        );
      },
    },
  );
  const body = response.body;
  assert.equal(response.status, 200);
  assert.equal(body.finished, true);
  assert.equal(body.items[0].bvid, bvid);
  const query = new URL(urls[1]).searchParams;
  assert.equal(query.get("pn"), "2");
  assert.equal(query.get("mid"), "123");
  assert.match(query.get("w_rid"), /^[0-9a-f]{32}$/);
  assert.equal(
    signSourceQuery(
      { mid: 123 },
      {
        img_url: "https://x/" + "a".repeat(32) + ".png",
        sub_url: "https://x/" + "b".repeat(32) + ".png",
      },
      1000,
    ),
    signSourceQuery(
      { mid: 123 },
      {
        img_url: "https://x/" + "a".repeat(32) + ".png",
        sub_url: "https://x/" + "b".repeat(32) + ".png",
      },
      1000,
    ),
  );
});

test("UP pagination covers all uploads and fingerprints include upload duration and publication time", async () => {
  const results = [];
  for (const [page, length, created] of [
    [1, "02:00", 100],
    [2, "03:00", 200],
  ]) {
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page },
      {
        policy,
        fetcher: async (url) =>
          Response.json(
            url.includes("/nav?")
              ? {
                  code: 0,
                  data: {
                    wbi_img: {
                      img_url: "https://i.example/" + "a".repeat(32) + ".png",
                      sub_url: "https://i.example/" + "b".repeat(32) + ".png",
                    },
                  },
                }
              : {
                  code: 0,
                  data: {
                    list: {
                      vlist: [{ bvid, title: "普通标题", length, created }],
                    },
                    page: { count: 31 },
                  },
                },
          ),
      },
    );
    assert.equal(response.status, 200);
    const body = response.body;
    assert.equal(body.finished, page === 2);
    assert.equal(body.items.length, 1);
    results.push(body.items[0]);
    assert.deepEqual(JSON.parse(body.items[0].sourceSignature), [
      "普通标题",
      length,
      null,
      null,
      created,
    ]);
  }
  assert.notEqual(results[0].sourceSignature, results[1].sourceSignature);
});

test("rejected and malformed source pages are errors, never successful empty imports", async () => {
  for (const data of [
    { code: -352, message: "blocked" },
    { code: 0, data: { page: { total: 100 } } },
    { code: 0, data: { archives: [], page: { total: 100 } } },
  ]) {
    const response = await readSourcePage(
      { kind: "season", input: "https://space.bilibili.com/123/lists/456" },
      { policy, fetcher: async () => Response.json(data) },
    );
    assert.equal(response.status, 502);
    assert.ok(response.body.message);
  }
});

test("deleted collections return a structured terminal error; temporary errors stay retryable", async () => {
  const request = () => ({
    kind: "season",
    input: "https://space.bilibili.com/123/lists/456",
  });
  const missing = await readSourcePage(request(), {
    policy,
    fetcher: async () => Response.json({ code: -404, message: "啥都木有" }),
  });
  assert.equal(missing.status, 410);
  assert.deepEqual(missing.body, {
    message: "合集不存在或已删除，请移除该订阅或更换来源链接。",
    code: "SOURCE_NOT_FOUND",
    retryable: false,
    upstreamCode: -404,
  });
  for (const [body, status] of [
    [{ code: -352, message: "blocked" }, 200],
    [{ code: 0, data: { v_voucher: "challenge" } }, 200],
    [{ code: -404, data: { v_voucher: "challenge" } }, 200],
    [{ code: -500, message: "temporary" }, 200],
    [{}, 429],
    [{}, 503],
  ]) {
    const response = await readSourcePage(request(), {
        policy,
        fetcher: async () => Response.json(body, { status }),
      }),
      result = response.body;
    assert.equal(response.status, 502);
    assert.equal(result.retryable, true);
    assert.notEqual(result.code, "SOURCE_NOT_FOUND");
  }
});

function favoritePage(list, folder) {
  return readSourcePage(
    { kind: "favorite", input: "789" },
    {
      policy,
      fetcher: async (url) => {
        const path = new URL(url).pathname;
        if (path === "/x/v3/fav/resource/list")
          return list instanceof Response ? list : Response.json(list);
        assert.equal(path, "/x/v3/fav/folder/info");
        return Response.json(folder);
      },
    },
  );
}

test("the favorite reader confirms missing folders and keeps other lookup failures retryable", async () => {
  const noData = { code: 0, data: null };
  const noInfo = {
    code: 0,
    data: { info: null, medias: null, has_more: false },
  };
  for (const [list, folder] of [
    [noData, noData],
    [noInfo, { code: 11010, message: "您访问的内容不存在", data: null }],
  ]) {
    const result = await favoritePage(list, folder);
    assert.equal(result.status, 410);
    assert.equal(result.body.code, "SOURCE_NOT_FOUND");
    assert.equal(result.body.retryable, false);
    assert.equal(
      result.body.message,
      "收藏夹不存在或已删除，请移除该订阅或更换来源链接。",
    );
  }
  const challenge = Response.json(
    { code: -404, data: null, message: "需要验证" },
    { headers: { "x-bili-gaia-vvoucher": "challenge" } },
  );
  for (const [list, folder, message] of [
    [challenge, undefined, /需要验证/],
    [
      { code: -403, message: "访问权限不足", data: null },
      undefined,
      /访问权限不足/,
    ],
    [
      noData,
      { code: 0, data: { id: 789, media_count: 2 } },
      /收藏夹未返回视频列表/,
    ],
    [noData, { code: -500, message: "暂时不可用", data: null }, /暂时不可用/],
    [noInfo, noData, /收藏夹未返回视频列表/],
    [{ code: 0 }, undefined, /来源未返回视频列表/],
  ]) {
    const result = await favoritePage(list, folder);
    assert.equal(result.status, 502);
    assert.equal(result.body.retryable, true);
    assert.notEqual(result.body.code, "SOURCE_NOT_FOUND");
    assert.match(result.body.message, message);
  }
});

test("public favorite folders can have an empty first page or a populated page", async () => {
  const empty = await favoritePage({
    code: 0,
    data: { info: { media_count: 0 }, medias: null, has_more: false },
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, {
    items: [],
    page: 1,
    total: 0,
    finished: true,
  });

  const populated = await favoritePage({
    code: 0,
    data: {
      info: { media_count: 22 },
      medias: [{ bvid, title: "video" }],
      has_more: true,
    },
  });
  assert.equal(populated.status, 200);
  assert.deepEqual(
    populated.body.items.map((item) => item.bvid),
    [bvid],
  );
  assert.equal(populated.body.total, 22);
  assert.equal(populated.body.finished, false);
});

test("rules prefer part titles, use aliases, leave ambiguous matches unclassified and reject ordinary videos", () => {
  const tracks = [
    { id: "a", title: "Song Alpha", aliases: [] },
    { id: "b", title: "Song Beta", aliases: ["別名曲"] },
    { id: "c", title: "Duplicate", aliases: [] },
    { id: "d", title: "Duplicate", aliases: [] },
  ];
  const plan = planSourceImport(tracks, {
    title: "【ニコカラ】Song Alpha",
    parts: [
      { page: 1, part: "別名曲" },
      { page: 2, part: "Duplicate" },
    ],
  });
  assert.equal(plan[0].trackId, null);
  assert.equal(plan[0].reason, "conflicting-song");
  assert.equal(plan[1].trackId, null);
  assert.equal(
    planSourceImport(tracks, {
      title: "普通视频",
      parts: [{ page: 1, part: "Song Alpha" }],
    }).length,
    0,
  );
  assert.equal(
    planSourceImport(tracks, {
      title: "Unknown",
      tags: ["カラオケ"],
      parts: [{ page: 1, part: "unknown" }],
    })[0].trackId,
    null,
  );
});

test("video reading retrieves source tags and preserves page metadata", async () => {
  const response = await readCollection(
    { url: "https://www.bilibili.com/video/" + bvid + "/" },
    async (url) =>
      Response.json({
        code: 0,
        data: url.includes("/tags?")
          ? [{ tag_name: "ニコカラ" }]
          : {
              bvid,
              title: "Song",
              owner: { mid: 123, name: "UP" },
              pages: [{ page: 1, part: "Song", duration: 120 }],
            },
      }),
    { policy },
  );
  const item = response.body.item;
  assert.equal(response.status, 200);
  assert.deepEqual(item.tags, ["ニコカラ"]);
  assert.equal(item.parts[0].duration, 120);
});

test("blocked UP listing uses public playback pagination and survives a new reader", async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, headers: options.headers });
    const path = new URL(url).pathname;
    if (path === "/x/web-interface/nav")
      return Response.json({
        code: -101,
        data: {
          wbi_img: {
            img_url: "https://x/" + "a".repeat(32) + ".png",
            sub_url: "https://x/" + "b".repeat(32) + ".png",
          },
        },
      });
    if (path === "/x/space/wbi/arc/search")
      return new Response("blocked", { status: 412 });
    assert.equal(path, "/x/v2/medialist/resource/list");
    const next = new URL(url).searchParams.get("oid");
    if (next === "31")
      return Response.json({
        code: 0,
        data: { media_list: null, total_count: 99, has_more: false },
      });
    return Response.json({
      code: 0,
      data: {
        media_list: Array.from({ length: next ? 1 : 30 }, (_, i) => ({
          bv_id: "BV" + String(next ? 31 : i + 1).padStart(10, "0"),
          title: "video " + i,
          id: next ? 31 : i + 1,
          upper: { mid: 123, name: "UP" },
          duration: 120,
          pubtime: 100,
        })),
        total_count: 31,
        has_more: true,
      },
    });
  };
  const read = async (page, after, reader = fetcher) => {
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page, after: after ?? undefined },
      { policy, fetcher: reader },
    );
    assert.equal(response.status, 200);
    return response.body;
  };
  const first = await read(1);
  assert.equal(first.finished, false);
  assert.equal(first.nextSourceCursor, "30");
  assert.equal(first.items.length, 30);
  const second = await read(2, first.nextSourceCursor, (url) =>
    fetcher(url, { headers: {} }),
  );
  assert.equal(second.finished, false);
  assert.equal(second.total, null);
  assert.equal(second.items.length, 1);
  assert.deepEqual(JSON.parse(second.items[0].sourceSignature), [
    "video 0",
    "02:00",
    null,
    null,
    100,
  ]);
  assert.equal(calls.filter((c) => c.url.includes("/wbi/")).length, 1);
  const final = await read(3, "31");
  assert.equal(final.finished, true);
  assert.equal(final.items.length, 0);
  const cached = await read(2, "30");
  assert.equal(cached.finished, false);
  assert.equal(calls.filter((c) => c.url.includes("/wbi/")).length, 1);
  assert.match(calls[0].headers.Referer, /space.bilibili.com\/123/);
  // An old job on page 2 without a saved cursor replays page 1, not page 1 as page 2.
  const legacy = await read(2);
  assert.equal(legacy.items.length, 1);
  assert.equal(calls.at(-1).url.includes("oid=30"), true);
});

test("UP ordinary upstream errors and cancellation do not trigger alternate requests", async () => {
  let calls = 0;
  const response = await readSourcePage(
    { kind: "uploader", input: "123" },
    {
      policy,
      fetcher: async () => {
        calls++;
        return new Response("down", { status: 503 });
      },
    },
  );
  assert.equal(response.status, 502);
  assert.equal(calls, 1);
  const controller = new AbortController();
  await assert.rejects(
    readSourcePage(
      { kind: "uploader", input: "123", signal: controller.signal },
      {
        policy,
        fetcher: async () => {
          controller.abort();
          throw Error("cancelled");
        },
      },
    ),
    { name: "AbortError" },
  );
  for (const query of [
    { page: 1, after: "30" },
    { page: 2, after: "bad" },
    { page: 2, after: "0" },
  ]) {
    const invalid = await readSourcePage(
      { kind: "uploader", input: "123", ...query },
      {
        policy,
        fetcher: () => {
          throw Error("invalid cursor must not fetch");
        },
      },
    );
    assert.equal(invalid.status, 400);
  }
});

test("UP short public pages include verified collaborations and stop only at explicit end", async () => {
  const calls = [];
  const fetcher = async (url) => {
    const u = new URL(url);
    calls.push(u);
    if (u.pathname === "/x/web-interface/nav")
      return Response.json({ code: -352 });
    if (u.pathname === "/x/web-interface/view")
      return Response.json({ code: 0, data: { staff: [{ mid: 123 }] } });
    const after = u.searchParams.get("oid");
    const ids =
      after === "8" ? [9, 10] : after === "10" ? [] : [1, 2, 3, 4, 5, 6, 7, 8];
    return Response.json({
      code: 0,
      data: {
        media_list: ids.length
          ? ids.map((id) => ({
              bv_id: "BV" + String(id).padStart(10, "0"),
              id,
              upper: { mid: id === 1 ? 456 : 123 },
              title: "Video",
              duration: 120,
              pubtime: 100,
            }))
          : null,
        total_count: after ? 35 : 38,
        has_more: ids.length > 0,
      },
    });
  };
  for (const [page, after, count, finished] of [
    [1, null, 8, false],
    [2, "8", 2, false],
    [3, "10", 0, true],
  ]) {
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page, after: after ?? undefined },
      { policy, fetcher },
    );
    assert.equal(response.status, 200);
    const body = response.body;
    assert.equal(body.items.length, count);
    assert.equal(body.finished, finished);
    assert.equal(body.total, null);
  }
  assert.equal(
    calls.filter((u) => u.pathname === "/x/web-interface/view").length,
    1,
  );
});

test("UP empty end is explicit; missing lists and verification failures remain errors", async () => {
  for (const data of [
    { has_more: false },
    { media_list: null, has_more: true },
    { media_list: [], has_more: true },
  ]) {
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page: 2, after: "8" },
      { policy, fetcher: async () => Response.json({ code: 0, data }) },
    );
    assert.equal(response.status, 502);
  }
  const response = await readSourcePage(
    { kind: "uploader", input: "123" },
    {
      policy,
      fetcher: async (url) =>
        Response.json(
          new URL(url).pathname === "/x/web-interface/nav"
            ? { code: -352 }
            : {
                code: 0,
                data: { media_list: null, has_more: false, total_count: 38 },
              },
        ),
    },
  );
  assert.equal(response.status, 200);
  const body = response.body;
  assert.equal(body.total, 0);
  assert.equal(body.finished, true);
});

test("合集里只写了 On / Off 的分 P 按视频总标题认歌（单曲重新检索用）", () => {
  const item = {
    bvid: "BV1Yeam6TEFT",
    title:
      "【 カラオケ 】【Poppin'Party】前へススメ！ BanG_Dream! （On Vocal & Off Vocal)",
    parts: [
      { page: 1, part: "On Vocal" },
      { page: 2, part: "Off Vocal" },
    ],
  };
  const plan = planSourceImport(
    [{ id: "a", title: "前へススメ！", aliases: [] }],
    item,
    [{ trackId: "a", displayName: "Poppin'Party" }],
  );
  assert.deepEqual(
    plan.map((p) => p.trackId),
    ["a", "a"],
  );
});
