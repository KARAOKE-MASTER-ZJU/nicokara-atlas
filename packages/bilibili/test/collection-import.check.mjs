import test from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import {
  BilibiliRequestPolicy,
  calculateVideoWeight,
  createBilibiliClient,
} from "@atlas/bilibili";
import { withVisitor } from "../../../tests/helpers/bilibili-visitor.mjs";

const quickPolicy = new BilibiliRequestPolicy({
  sleep: () => Promise.resolve(),
});
const readCollection = (input, fetcher, { policy = quickPolicy } = {}) =>
  createBilibiliClient({ policy, fetcher }).readCollection(input);
const visitorReadCollection = (input, fetcher, options) =>
  readCollection(input, withVisitor(fetcher), options);

function videoFetcher(video) {
  return async (url) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, "https://api.bilibili.com");
    assert.equal(searchParams.get("bvid"), video.bvid);
    if (pathname === "/x/tag/archive/tags")
      return Response.json({ code: 0, data: [] });
    assert.equal(pathname, "/x/web-interface/wbi/view");
    return Response.json({ code: 0, data: video });
  };
}

test("collection reader validates video links and preserves all parts", async () => {
  const parts = [
    { page: 1, cid: 101, part: "Song", duration: 120 },
    { page: 2, cid: 102, part: "Other", duration: 130 },
  ];
  const response = await visitorReadCollection(
    { url: "https://www.bilibili.com/video/BV1qs411Z7KX/?p=2" },
    videoFetcher({
      bvid: "BV1qs411Z7KX",
      title: "合集",
      owner: { name: "UP", mid: 123 },
      pages: parts,
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.item.parts, parts);

  let fetchedInvalidLink = false;
  const invalid = await readCollection(
    { url: "https://evil.com/video/BV1qs411Z7KX/" },
    async () => {
      fetchedInvalidLink = true;
      return Response.error();
    },
  );
  assert.equal(invalid.status, 400);
  assert.equal(fetchedInvalidLink, false);
  assert.equal(
    (
      await visitorReadCollection(
        { url: "https://www.bilibili.com/video/BV1qs411Z7KX/" },
        async () => Response.json({ code: -404 }),
      )
    ).status,
    502,
  );
});

test("视频在合集里时读出合集名和它在合集里的标题，不在合集里为 null", async () => {
  const base = {
    bvid: "BV1svkRBKE9h",
    title: "【ai生成】印尼水产落泪十年目",
    owner: { name: "UP", mid: 1 },
    pages: [{ page: 1, cid: 11, part: "", duration: 200 }],
  };
  const inSeason = await visitorReadCollection(
    { url: "https://www.bilibili.com/video/BV1svkRBKE9h/" },
    videoFetcher({
      ...base,
      ugc_season: {
        id: 7,
        title: " 邦多利ktv劲歌金曲 ",
        sections: [
          { episodes: [{ bvid: "BV1aa411c7mA", title: "别的一集" }] },
          {
            episodes: [
              {
                bvid: "BV1svkRBKE9h",
                title: "イニシャル + ティアドロップス（十周年）",
              },
            ],
          },
        ],
      },
    }),
  );
  assert.equal(inSeason.status, 200);
  assert.deepEqual(inSeason.body.item.season, {
    title: "邦多利ktv劲歌金曲",
    itemTitle: "イニシャル + ティアドロップス（十周年）",
  });
  const alone = await visitorReadCollection(
    { url: "https://www.bilibili.com/video/BV1svkRBKE9h/" },
    videoFetcher(base),
  );
  assert.equal(alone.body.item.season, null);
});

test("shared weighting uses favorites, time and collection statistics", async () => {
  const now = 1800000000,
    published = now - 86400 * 70;
  assert.equal(calculateVideoWeight(1000, 50, published, now), 46.89);
  assert.equal(calculateVideoWeight(1000, 50, 0, now), 0);
  const response = await visitorReadCollection(
    { url: "https://www.bilibili.com/video/BV1qs411Z7KX/" },
    videoFetcher({
      bvid: "BV1qs411Z7KX",
      title: "合集",
      pubdate: published,
      stat: { view: 1000, favorite: 50 },
      pages: [{ page: 1, part: "Song", duration: 123 }],
    }),
  );
  const item = response.body.item;
  assert.equal(item.play, 1000);
  assert.equal(item.favorites, 50);
  assert.equal(item.videoWeight, calculateVideoWeight(1000, 50, published));
});

test("video details use the signed anonymous session inside the rate policy and preserve all pages and tags", async () => {
  const admission = new AsyncLocalStorage();
  const outsidePolicy = [];
  const id = "BV1gDpu6zEDg";
  const fetcher = async (url, options) => {
    const u = new URL(url);
    if (!admission.getStore()) outsidePolicy.push(u.pathname);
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
  const response = await readCollection(
    { url: "https://www.bilibili.com/video/" + id + "/" },
    fetcher,
    { policy: { run: (operation) => admission.run(true, operation) } },
  );
  assert.equal(response.status, 200);
  const { item } = response.body;
  assert.equal(item.metadataComplete, true);
  assert.equal(item.parts.length, 2);
  assert.equal(item.uploaderId, "123");
  assert.deepEqual(item.tags, ["ニコカラ"]);
  assert.equal(item.favorites, 10);
  assert.deepEqual(outsidePolicy, []);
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
    const result = await visitorReadCollection(
      { url: "https://www.bilibili.com/video/BV1gDpu6zEDg/" },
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
    visitorReadCollection(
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
