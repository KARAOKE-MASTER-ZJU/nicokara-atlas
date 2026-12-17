import test from "node:test";
import assert from "node:assert/strict";
import {
  createBilibiliClient,
  detectImportSource,
  parseImportSource,
} from "@atlas/bilibili";
import { planSourceImport } from "@atlas/shared/rules/new-resource-rules";
import { withVisitor } from "../../../tests/helpers/bilibili-visitor.mjs";

const bvid = "BV1fpv6BaEHD";
const policy = {
  run: async (operation, signal) => {
    signal?.throwIfAborted();
    return operation();
  },
};
const client = (fetcher) =>
  createBilibiliClient({ policy, fetcher: withVisitor(fetcher) });
const readSourcePage = (input, { fetcher }) =>
  client(fetcher).readSourcePage(input);
const readSeasonCollection = (input, { fetcher }) =>
  client(fetcher).readSeasonCollection(input);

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

test("系列和合集翻页保留视频总秒数，缺时长时不把它当成零秒", async () => {
  for (const kind of ["series", "season"]) {
    const { body } = await readSourcePage(
      { kind, input: "https://space.bilibili.com/123/lists/456?type=" + kind },
      {
        fetcher: async () =>
          Response.json({
            code: 0,
            data: {
              archives: [{ bvid, duration: 586 }, { bvid: "BV1aa411c7mA" }],
              page: { total: 2 },
            },
          }),
      },
    );
    assert.deepEqual(
      body.items.map((item) => item.duration),
      [586, undefined],
    );
  }
});

test("rejected and malformed source pages are errors, never successful empty imports", async () => {
  for (const data of [
    { code: -352, message: "blocked" },
    { code: 0, data: { page: { total: 100 } } },
    { code: 0, data: { archives: [], page: { total: 100 } } },
  ]) {
    const response = await readSourcePage(
      { kind: "season", input: "https://space.bilibili.com/123/lists/456" },
      { fetcher: async () => Response.json(data) },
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

test("收藏夹条目按 attr 判断失效：1 和 9 都算，标题没被替换时也算", async () => {
  const media = (id, attr, title = "正常标题") => ({
    bvid: "BV1fpv6BaE" + id,
    title,
    attr,
  });
  const result = await favoritePage({
    code: 0,
    data: {
      info: { media_count: 4 },
      medias: [
        media("H0", 0),
        media("H1", 1, "已失效视频"),
        media("H9", 9),
        media("HX", 1),
      ],
      has_more: false,
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.body.items.map((item) => [item.bvid.slice(-2), item.unavailable]),
    [
      ["H0", false],
      ["H1", true],
      ["H9", true],
      ["HX", true],
    ],
  );
});

test("来源名称取 UP 主昵称、合集或收藏夹标题，以及指定系列的名称", async () => {
  const list = "https://space.bilibili.com/123/lists/456";
  const reader = client(async (url) => {
    const { pathname, searchParams } = new URL(url);
    let data;
    switch (pathname) {
      case "/x/web-interface/card":
        assert.equal(searchParams.get("mid"), "123");
        data = {
          card: {
            mid: 123,
            name: "字幕组甲",
            sign: "",
            level_info: { current_level: 4 },
          },
        };
        break;
      case "/x/polymer/web-space/seasons_archives_list":
        assert.equal(searchParams.get("season_id"), "456");
        data = {
          meta: { name: "歌曲合集" },
          archives: [{ bvid, title: "第一首歌" }],
          page: { total: 1 },
        };
        break;
      case "/x/v3/fav/resource/list":
        assert.equal(searchParams.get("media_id"), "789");
        data = {
          info: { title: "我的收藏", media_count: 0 },
          medias: null,
          has_more: false,
        };
        break;
      case "/x/series/series":
        assert.equal(searchParams.get("series_id"), "456");
        data = { meta: { name: "演出列表" }, recent_aids: [] };
        break;
      default:
        throw Error("意外的请求：" + pathname);
    }
    return Response.json({ code: 0, data });
  });
  assert.equal(
    await reader.readSourceTitle("uploader", "https://space.bilibili.com/123"),
    "字幕组甲",
  );
  assert.equal(
    await reader.readSourceTitle("season", list + "?type=season"),
    "歌曲合集",
  );
  assert.equal(await reader.readSourceTitle("favorite", "789"), "我的收藏");
  assert.equal(
    await reader.readSourceTitle("series", list + "?type=series"),
    "演出列表",
  );
});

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

test("收藏夹返回视频总时长，缺时长时仍提供分 P 数", async () => {
  const populated = await favoritePage({
    code: 0,
    data: {
      info: { media_count: 2 },
      medias: [
        { bvid, title: "two parts", page: 2, duration: 386 },
        { bvid: "BV1fpv6BaEHE", title: "one part", page: 1 },
      ],
      has_more: false,
    },
  });
  assert.equal(populated.status, 200);
  assert.deepEqual(
    populated.body.items.map((item) => [item.duration, item.partCount]),
    [
      [386, 2],
      [undefined, 1],
    ],
  );
});

const seasonView = (overrides = {}) => ({
  code: 0,
  data: {
    ugc_season: {
      id: 456,
      title: "合集甲",
      ep_count: 2,
      sections: [
        {
          episodes: [
            {
              bvid,
              title: "群青",
              pages: [
                { cid: 1, page: 1 },
                { cid: 2, page: 2 },
              ],
            },
            {
              bvid: "BV1fpv6BaEHE",
              title: "夜に駆ける",
              pages: [{ cid: 3, page: 1 }],
            },
          ],
        },
      ],
      ...overrides,
    },
  },
});

test("合集一次读全：第一次先取列表第一页当入口，之后只读一次详情", async () => {
  const calls = [];
  const fetcher = async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/x/polymer/web-space/seasons_archives_list")
      return Response.json({
        code: 0,
        data: { meta: { name: "合集甲" }, archives: [{ bvid }] },
      });
    assert.equal(path, "/x/web-interface/wbi/view");
    return Response.json(seasonView());
  };
  const first = await readSeasonCollection(
    { input: "https://space.bilibili.com/123/lists/456?type=season" },
    { fetcher },
  );
  assert.deepEqual(
    first.items.map((item) => [item.bvid, item.cids]),
    [
      [bvid, [1, 2]],
      ["BV1fpv6BaEHE", [3]],
    ],
  );
  assert.equal(first.title, "合集甲");
  assert.equal(first.anchor, bvid);
  assert.deepEqual(calls, [
    "/x/polymer/web-space/seasons_archives_list",
    "/x/web-interface/wbi/view",
  ]);

  // 记住入口以后只读一次详情
  calls.length = 0;
  const second = await readSeasonCollection(
    {
      input: "https://space.bilibili.com/123/lists/456?type=season",
      anchor: bvid,
    },
    { fetcher },
  );
  assert.deepEqual(second.items, first.items);
  assert.deepEqual(calls, ["/x/web-interface/wbi/view"]);
});

test("合集读不全时不给结果：总数对不上或有分 P 缺 cid 都退回逐页读", async () => {
  const calls = [];
  const fetcher = (body) => async (url) => {
    calls.push(new URL(url).pathname);
    return Response.json(body);
  };
  const mismatched = await readSeasonCollection(
    {
      input: "https://space.bilibili.com/123/lists/456?type=season",
      anchor: bvid,
    },
    { fetcher: fetcher(seasonView({ ep_count: 3 })) },
  );
  assert.equal(mismatched.items, undefined);
  assert.equal(calls.length, 1);

  const incomplete = seasonView();
  incomplete.data.ugc_season.sections[0].episodes[1].pages = [];
  const missing = await readSeasonCollection(
    {
      input: "https://space.bilibili.com/123/lists/456?type=season",
      anchor: bvid,
    },
    { fetcher: fetcher(incomplete) },
  );
  assert.equal(missing.items, undefined);

  // 读到的不是这个合集（成员被移走）同样不算数
  const other = await readSeasonCollection(
    {
      input: "https://space.bilibili.com/123/lists/456?type=season",
      anchor: bvid,
    },
    { fetcher: fetcher(seasonView({ id: 999 })) },
  );
  assert.equal(other.items, undefined);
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

test("UP listing uses public playback pagination by cursor", async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, headers: options.headers });
    const path = new URL(url).pathname;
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
        })),
        total_count: 31,
        has_more: true,
      },
    });
  };
  const shared = client(fetcher);
  const read = async (page, after) => {
    const response = await shared.readSourcePage({
      kind: "uploader",
      input: "123",
      page,
      after: after ?? undefined,
    });
    assert.equal(response.status, 200);
    return response.body;
  };
  const first = await read(1);
  assert.equal(first.finished, false);
  assert.equal(first.nextSourceCursor, "30");
  assert.equal(first.items.length, 30);
  const second = await read(2, first.nextSourceCursor);
  assert.equal(second.finished, false);
  assert.equal(second.total, null);
  assert.equal(second.items.length, 1);
  const final = await read(3, "31");
  assert.equal(final.finished, true);
  assert.equal(final.items.length, 0);
  const cached = await read(2, "30");
  assert.equal(cached.finished, false);
  assert.match(calls[0].headers.Referer, /space.bilibili.com\/123/);
});

test("UP upstream errors and cancellation end the read without further requests", async () => {
  let calls = 0;
  const response = await readSourcePage(
    { kind: "uploader", input: "123" },
    {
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
    { page: 2 },
    { page: 2, after: "bad" },
    { page: 2, after: "0" },
  ]) {
    const invalid = await readSourcePage(
      { kind: "uploader", input: "123", ...query },
      {
        fetcher: () => {
          throw Error("invalid cursor must not fetch");
        },
      },
    );
    assert.equal(invalid.status, 400);
  }
});

test("UP listing returns collaborations from short playback pages without fetching video details", async () => {
  const calls = [];
  const fetcher = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname);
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
      { fetcher },
    );
    assert.equal(response.status, 200);
    const body = response.body;
    assert.equal(body.items.length, count);
    if (page === 1) assert.equal(body.items[0].bvid, "BV0000000001");
    assert.equal(body.finished, finished);
    assert.equal(body.total, null);
  }
  assert.deepEqual(calls, Array(3).fill("/x/v2/medialist/resource/list"));
});

test("UP listing carries the part cids so scans can tell whether a video is complete", async () => {
  const fetcher = async () =>
    Response.json({
      code: 0,
      data: {
        media_list: [
          {
            bv_id: "BV1aa411c7mA",
            id: 1,
            upper: { mid: 123 },
            title: "群青",
            duration: 200,
            pubtime: 100,
            pages: [
              { id: 1001, title: "群青" },
              { id: 1002, title: "群青 (off vocal)" },
            ],
          },
          {
            bv_id: "BV1bb411c7mB",
            id: 2,
            upper: { mid: 123 },
            title: "夜に駆ける",
            duration: 200,
            pubtime: 100,
          },
        ],
        total_count: 2,
        has_more: false,
      },
    });
  const response = await readSourcePage(
    { kind: "uploader", input: "123", page: 1 },
    { fetcher },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.body.items.map((item) => item.cids),
    [[1001, 1002], undefined],
  );
});

test("UP 主的零投稿首页和有投稿的末尾确认页都只读一次", async () => {
  for (const [page, after, total_count] of [
    [1, undefined, 0],
    [2, "8", 38],
  ]) {
    let requests = 0;
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page, after },
      {
        fetcher: async () => {
          requests++;
          return Response.json({
            code: 0,
            data: { media_list: null, has_more: false, total_count },
          });
        },
      },
    );
    assert.equal(requests, 1);
    assert.equal(response.status, 200);
    assert.equal(response.body.finished, true);
    assert.deepEqual(response.body.items, []);
  }
});

test("UP 主投稿遇到空数组或后续页总数归零，沿用游标重试并继续翻页", async () => {
  const calls = [];
  const pages = [
    { media_list: [], has_more: false, total_count: 38 },
    { media_list: null, has_more: false, total_count: 0 },
    { media_list: [{ bv_id: bvid, id: 9 }], has_more: true, total_count: 38 },
    { media_list: null, has_more: false, total_count: 38 },
  ];
  const reader = client(async (url) => {
    calls.push(new URL(url).searchParams.get("oid"));
    return Response.json({ code: 0, data: pages.shift() });
  });
  const query = { kind: "uploader", input: "123" };
  const next = await reader.readSourcePage({ ...query, page: 2, after: "8" });
  assert.equal(next.body.finished, false);
  assert.deepEqual(
    next.body.items.map((item) => item.bvid),
    [bvid],
  );
  const end = await reader.readSourcePage({
    ...query,
    page: 3,
    after: next.body.nextSourceCursor,
  });
  assert.equal(end.body.finished, true);
  assert.deepEqual(calls, ["8", "8", "8", "9"]);
});

test("UP listing accepts an explicit empty end and rejects missing or incomplete pages", async () => {
  for (const data of [
    { has_more: false },
    { media_list: null, has_more: true },
    { media_list: [], has_more: true },
  ]) {
    const response = await readSourcePage(
      { kind: "uploader", input: "123", page: 2, after: "8" },
      { fetcher: async () => Response.json({ code: 0, data }) },
    );
    assert.equal(response.status, 502);
  }
  const response = await readSourcePage(
    { kind: "uploader", input: "123" },
    {
      fetcher: async () =>
        Response.json({
          code: 0,
          data: { media_list: null, has_more: false, total_count: 38 },
        }),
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
