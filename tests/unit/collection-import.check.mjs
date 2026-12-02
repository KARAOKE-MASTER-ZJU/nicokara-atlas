import test from "node:test";
import assert from "node:assert/strict";
import { calculateVideoWeight, createBilibiliClient } from "@atlas/bilibili";
import { collectionWeightChanges } from "#atlas-server/dist/domains/resources/collection-weights.js";

const { readCollection } = createBilibiliClient();

test("collection endpoint validates links and preserves pages", async () => {
  let called = 0;
  const fetcher = async (url) => {
    called++;
    assert.equal(
      url,
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1qs411Z7KX",
    );
    return Response.json({
      code: 0,
      data: {
        bvid: "BV1qs411Z7KX",
        title: "合集",
        owner: { name: "UP", mid: 123 },
        pages: [
          { page: 1, part: "Song", duration: 120 },
          { page: 2, part: "Other", duration: 130 },
        ],
      },
    });
  };
  const response = await readCollection(
    { url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=2" },
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(response.body.item.parts.length, 2);
  assert.equal(
    (
      await readCollection(
        { url: "https://evil.com/video/BV1qs411Z7KX/" },
        fetcher,
      )
    ).status,
    400,
  );
  assert.equal(called, 1);
  assert.equal(
    (
      await readCollection(
        { url: "https://www.bilibili.com/video/BV1qs411Z7KX/" },
        async () => Response.json({ code: -404 }),
      )
    ).status,
    502,
  );
});

test("shared weighting uses favorites, time and collection statistics", async () => {
  const now = 1800000000,
    published = now - 86400 * 70;
  assert.equal(calculateVideoWeight(1000, 50, published, now), 46.89);
  assert.equal(calculateVideoWeight(1000, 50, 0, now), 0);
  const response = await readCollection(
    { url: "https://www.bilibili.com/video/BV1qs411Z7KX/" },
    async () =>
      Response.json({
        code: 0,
        data: {
          bvid: "BV1qs411Z7KX",
          title: "合集",
          pubdate: published,
          stat: { view: 1000, favorite: 50 },
          pages: [{ page: 1, part: "Song", duration: 123 }],
        },
      }),
  );
  const item = response.body.item;
  assert.equal(item.play, 1000);
  assert.equal(item.favorites, 50);
  assert.equal(item.videoWeight, calculateVideoWeight(1000, 50, published));
});

test("backfill only updates zero-weight collection resources and groups requests by BV", async () => {
  const videos = [
    {
      id: "video-collection-a",
      priority: 0,
      url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=1",
    },
    {
      id: "video-collection-b",
      priority: 0,
      url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=2",
    },
    {
      id: "video-auto-a",
      priority: 0,
      url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=3",
    },
    {
      id: "video-collection-c",
      priority: 9,
      url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=4",
    },
  ];
  let loads = 0;
  const plan = await collectionWeightChanges(videos, async () => {
    loads++;
    return { videoWeight: 200 };
  });
  assert.equal(loads, 1);
  assert.equal(plan.changes.length, 2);
  assert.equal(plan.failures.length, 0);
  assert.equal(plan.changes[0].fields[0].before.value, 0);
  assert.equal(plan.changes[0].fields[0].after.value, 200);
  assert.equal(videos[0].priority, 0);
  const failed = await collectionWeightChanges(videos, async () => {
    throw new Error("network");
  });
  assert.equal(failed.changes.length, 0);
  assert.equal(failed.failures.length, 1);
});

test("blocked video details use a signed anonymous session and preserve all pages and tags", async () => {
  const calls = [];
  const id = "BV1gDpu6zEDg";
  const fetcher = async (url, options) => {
    const u = new URL(url);
    calls.push(u);
    if (u.pathname === "/x/web-interface/view")
      return new Response("blocked", { status: 412 });
    if (u.hostname === "www.bilibili.com")
      return new Response("", {
        headers: { "set-cookie": "buvid3=anonymous; Path=/" },
      });
    if (u.pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_4: "four" } });
    if (u.pathname === "/x/web-interface/nav")
      return Response.json({
        code: -101,
        data: {
          wbi_img: {
            img_url: "https://x/" + "a".repeat(32) + ".png",
            sub_url: "https://x/" + "b".repeat(32) + ".png",
          },
        },
      });
    if (u.pathname === "/x/tag/archive/tags")
      return Response.json({ code: 0, data: [{ tag_name: "ニコカラ" }] });
    assert.equal(u.pathname, "/x/web-interface/wbi/view");
    assert.match(u.searchParams.get("w_rid"), /^[a-f0-9]{32}$/);
    assert.match(options.headers.Cookie, /buvid3=anonymous/);
    assert.match(options.headers.Cookie, /buvid4=four/);
    return Response.json({
      code: 0,
      data: {
        bvid: id,
        title: "Song",
        videos: 2,
        owner: { name: "UP", mid: 123 },
        stat: { view: 100, favorite: 10 },
        pubdate: 100,
        pages: [
          { page: 1, part: "On Vocal", duration: 120 },
          { page: 2, part: "Off Vocal", duration: 121 },
        ],
      },
    });
  };
  let admissions = 0;
  const policy = {
    run: async (operation) => {
      admissions++;
      return operation();
    },
  };
  const request = () => ({
    bulk: true,
    url: "https://www.bilibili.com/video/" + id + "/",
  });
  for (let i = 0; i < 2; i++) {
    const response = await readCollection(request(), fetcher, { policy });
    assert.equal(response.status, 200);
    const { item } = response.body;
    assert.equal(item.metadataComplete, true);
    assert.equal(item.parts.length, 2);
    assert.equal(item.uploaderId, "123");
    assert.deepEqual(item.tags, ["ニコカラ"]);
    assert.equal(item.favorites, 10);
  }
  assert.equal(
    calls.filter((u) => u.pathname === "/x/web-interface/nav").length,
    1,
  );
  assert.equal(admissions, calls.length);
});

test("signed video details never import incomplete or mismatched metadata and tag failures stay distinct", async () => {
  for (const mode of ["pages", "identity", "tags"]) {
    const fetcher = async (url) => {
      const u = new URL(url);
      if (u.pathname === "/x/tag/archive/tags")
        return new Response("blocked", { status: 412 });
      return Response.json({
        code: 0,
        data: {
          bvid: mode === "identity" ? "BV1qs411Z7KX" : "BV1gDpu6zEDg",
          title: "Song",
          videos: mode === "pages" ? 2 : 1,
          pages: [{ page: 1, part: "Song", duration: 120 }],
        },
      });
    };
    const result = await readCollection(
      { bulk: true, url: "https://www.bilibili.com/video/BV1gDpu6zEDg/" },
      fetcher,
      { policy: { run: (operation) => operation() } },
    );
    assert.equal(result.status, 502);
    const body = result.body;
    assert(!body.item);
    assert.equal(
      body.code,
      mode === "tags"
        ? "BILIBILI_REQUEST_REJECTED"
        : "VIDEO_METADATA_INCOMPLETE",
    );
    if (mode === "tags") assert.equal(body.stage, "视频标签");
  }
  const controller = new AbortController();
  await assert.rejects(
    readCollection(
      {
        url: "https://www.bilibili.com/video/BV1gDpu6zEDg/",
        signal: controller.signal,
      },
      async () => {
        controller.abort();
        throw Error("cancelled");
      },
    ),
    { name: "AbortError" },
  );
});

test("manual video reading bypasses tag discovery while keeping complete part metadata", async () => {
  const calls = [];
  const response = await readCollection(
    {
      bulk: true,
      manual: true,
      url: "https://www.bilibili.com/video/BV1gDpu6zEDg/",
    },
    async (url) => {
      calls.push(url);
      return Response.json({
        code: 0,
        data: {
          bvid: "BV1gDpu6zEDg",
          title: "普通视频",
          videos: 2,
          pages: [
            { page: 1, part: "On Vocal", duration: 5 },
            { page: 2, part: "Off Vocal", duration: 5 },
          ],
        },
      });
    },
    { policy: { run: (operation) => operation() } },
  );
  assert.equal(response.status, 200);
  const { item } = response.body;
  assert.equal(calls.length, 1);
  assert.equal(item.parts.length, 2);
  assert.deepEqual(item.tags, []);
  assert.equal(item.metadataComplete, true);
});

test("an explicitly calculated zero-favorite weight does not need a backfill", async () => {
  const videos = [
    {
      id: "video-collection-zero",
      priority: 0,
      url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=1",
      weightMetadata: {
        version: "favorites-time365-collection5-v1",
        favorites: 0,
      },
    },
  ];
  const plan = await collectionWeightChanges(videos, async () => {
    throw Error("already scored");
  });
  assert.equal(plan.collections, 0);
  assert.deepEqual(plan.failures, []);
});
