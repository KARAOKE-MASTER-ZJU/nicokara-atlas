// 订阅与失效检查的行为检查：B 站用假数据，数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BilibiliRequestPolicy, createBilibiliClient } from "@atlas/bilibili";
import { withVisitor } from "../../../../tests/helpers/bilibili-visitor.mjs";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { bilibili as upstream } from "../../dist/infra/bilibili/runtime.js";
import { bilibiliReaders } from "../../dist/modules/submissions/readers.js";
import { runAvailability } from "../../dist/modules/subscriptions/availability.js";
import { runDueSubscription } from "../../dist/modules/subscriptions/service.js";
import { readSettings } from "../../dist/modules/subscriptions/settings.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";

const video = (bvid, title, pages = 1) => ({
  bvid,
  title,
  author: "字幕组",
  uploaderId: "101",
  videoWeight: 1,
  parts: Array.from({ length: pages }, (_, i) => ({
    page: i + 1,
    cid: 1001 + i,
    part: pages > 1 ? title + " P" + (i + 1) : "",
    duration: 200,
  })),
});

/** 假的 B 站：UP 主投稿按页返回（最新在前），可以往最前面加新投稿 */
function fakeBilibili({ favoriteDuration = true } = {}) {
  const videos = new Map();
  let uploads = [];
  const gone = new Set();
  const sourceCalls = [];
  const videoCalls = [];
  const seasonCalls = [];
  const seasonBroken = { value: false };
  const add = (bvid, title, pages) =>
    videos.set(bvid, video(bvid, title, pages));
  return {
    videos,
    gone,
    sourceCalls,
    videoCalls,
    seasonCalls,
    seasonBroken,
    upload(bvid, title, pages) {
      add(bvid, title, pages);
      uploads = [{ bvid, title }, ...uploads];
    },
    readers: {
      async video(id) {
        videoCalls.push(id);
        if (!videos.has(id)) throw new Error("视频不存在");
        return videos.get(id);
      },
      async source({ page, kind }) {
        sourceCalls.push(page);
        const size = 2;
        const items = uploads
          .slice((page - 1) * size, page * size)
          .map((item) => {
            const parts = videos.get(item.bvid)?.parts ?? [];
            if (kind === "uploader")
              return { ...item, cids: parts.map((part) => part.cid) };
            const duration = parts.reduce(
              (sum, part) => sum + part.duration,
              0,
            );
            if (kind === "favorite")
              return {
                ...item,
                partCount: parts.length,
                ...(favoriteDuration ? { duration } : {}),
              };
            return { ...item, duration };
          });
        return { page, items, finished: page * size >= uploads.length };
      },
      // 合集：一次读全，每集带完整分 P；seasonBroken 时假装读不到合集面板
      async collection({ anchor }) {
        seasonCalls.push(anchor ?? null);
        if (seasonBroken.value)
          return { page: 1, total: null, finished: false };
        const items = uploads.map((item) => ({
          bvid: item.bvid,
          title: item.title,
          cids: videos.get(item.bvid)?.parts.map((part) => part.cid),
        }));
        return {
          items,
          page: 1,
          total: items.length,
          finished: true,
          anchor: items[0]?.bvid,
        };
      },
      async availability(bvid) {
        if (gone.has(bvid)) return { status: "gone", reason: "视频已失效" };
        const known = videos.get(bvid);
        return known
          ? { status: "ok", pages: known.parts }
          : { status: "unknown" };
      },
    },
  };
}

/** 让库里所有资源都超过当前设置的复查间隔 */
const ageAll = async (db) => {
  const { recheckHours } = await readSettings(db);
  await db.query(
    "UPDATE videos SET checked_at=now()-$1::int*interval '1 hour'",
    [recheckHours + 1],
  );
};
/** 立即跑一次失效检查（不等运行间隔） */
const check = (db, readers) => runAvailability(db, readers, { force: true });

async function setup(options) {
  const db = await openTestDatabase();
  for (const [name, role, token] of [
    ["admin", "admin", "admin-token"],
    ["member", "user", "member-token"],
  ]) {
    const id = randomUUID();
    await db.query("INSERT INTO profiles(id,username,role) VALUES($1,$2,$3)", [
      id,
      name,
      role,
    ]);
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(token), id],
    );
  }
  await bindTestAccount(db, "member");
  const bilibili = fakeBilibili(options);
  const api = createTestApp(db, { readers: bilibili.readers });
  const call = async (method, url, body, token = "admin-token") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        Cookie: "__Host-atlas_session=" + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const library = async () => (await call("GET", "/library?all=1")).body;
  return { db, call, library, bilibili };
}

test("添加时留空才查来源名称，失败可用默认名创建，改名须填写名称", async (t) => {
  const { db, call, bilibili } = await setup();
  t.after(() => db.end());
  const lookedUp = [];
  bilibili.readers.sourceTitle = bilibiliReaders.sourceTitle;
  t.mock.method(upstream, "readSourceTitle", async (kind, input) => {
    lookedUp.push([kind, input]);
    if (input === "456") throw new Error("B 站暂时受限");
    return "  字幕组甲  ";
  });
  const subscribe = async (body) => {
    const result = await call("POST", "/subscriptions", body);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
  };
  const named = await subscribe({ link: "123", name: "  " });
  assert.equal(named.name, "字幕组甲");
  assert.equal((await subscribe({ link: "456" })).name, "UP 主 456");
  assert.equal(
    (await subscribe({ link: "789", name: " 我的别名 " })).name,
    "我的别名",
  );
  assert.deepEqual(lookedUp, [
    ["uploader", "123"],
    ["uploader", "456"],
  ]);

  const url = "/subscriptions/" + named.id;
  assert.equal(
    (await call("PATCH", url, { name: " 收藏 " })).body.name,
    "收藏",
  );
  assert.equal((await call("PATCH", url, { name: "  " })).status, 400);
  const saved = (await call("GET", "/subscriptions")).body.find(
    (row) => row.id === named.id,
  );
  assert.equal(saved.name, "收藏");
});

test("订阅按来源识别 UP 主，站内昵称优先于该 UP 主的订阅名", async (t) => {
  const { db, call, bilibili } = await setup();
  t.after(() => db.end());
  const add = async (link, name) => {
    const result = await call("POST", "/subscriptions", { link, name });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
  };
  const owner = (sub) => [sub.ownerMid, sub.ownerName];
  const uploader = await add("https://space.bilibili.com/101", "常听的字幕组");
  assert.deepEqual(owner(uploader), [101, "常听的字幕组"]);
  const season = await add(
    "https://space.bilibili.com/101/lists/765?type=season",
    "合集",
  );
  assert.deepEqual(owner(season), [101, "常听的字幕组"]);
  const series = await add(
    "https://space.bilibili.com/202/channel/seriesdetail?sid=101",
    "列表",
  );
  assert.deepEqual(owner(series), [202, null]);
  const favorite = await add(
    "https://space.bilibili.com/101/favlist?fid=202",
    "收藏夹",
  );
  assert.deepEqual(owner(favorite), [101, "常听的字幕组"]);
  assert.deepEqual(
    owner(
      await add(
        "https://www.bilibili.com/medialist/detail/ml101",
        "公开收藏夹",
      ),
    ),
    [null, null],
  );
  await db.query(
    "INSERT INTO subscriptions(id,kind,target,name) VALUES('u_folder','favorite','101','只有收藏夹编号')",
  );
  const bvid = "BV1aa411c7mA";
  const single = await add(bvid, "视频");
  assert.deepEqual(owner(single), [null, null]);

  bilibili.upload(bvid, "多 P 卡拉OK", 2);
  await call("POST", "/submissions", { links: [bvid] });
  const list = (await call("GET", "/subscriptions")).body;
  assert.equal(list.length, 7);
  for (const { id } of [uploader, season, favorite, single]) {
    assert.deepEqual(owner(list.find((s) => s.id === id)), [101, "字幕组"]);
  }
  assert.deepEqual(owner(list.find((s) => s.id === "u_folder")), [null, null]);
  const updated = await call("PATCH", "/subscriptions/" + series.id, {
    name: "改名后的列表",
  });
  assert.deepEqual(owner(updated.body), [202, null]);
});

test("只有管理员能管理订阅；同一来源不能订阅两次", async () => {
  const { db, call } = await setup();
  try {
    const link = "https://space.bilibili.com/101";
    assert.equal(
      (await call("POST", "/subscriptions", { link }, "member-token")).status,
      403,
    );
    const created = await call("POST", "/subscriptions", { link });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.kind, "uploader");
    assert.equal((await call("POST", "/subscriptions", { link })).status, 409);
    const updated = await call("PATCH", "/subscriptions/" + created.body.id, {
      enabled: false,
      intervalHours: 6,
    });
    assert.deepEqual(
      [updated.body.enabled, updated.body.intervalHours],
      [false, 6],
    );
    assert.equal(
      (await call("DELETE", "/subscriptions/" + created.body.id, {})).status,
      200,
    );
    assert.deepEqual((await call("GET", "/subscriptions")).body, []);
  } finally {
    await db.end();
  }
});

test("UP 主订阅增量扫描只收新投稿，已在库里的分 P 和被排除的资源保留原状", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1cc411c7mC", "迷星叫 ニコカラ", 2);
    const { body: sub } = await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });

    const first = await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(first, {
      found: 2,
      created: 3,
      reviewing: 3,
      known: 0,
      failed: 0,
    });
    let videos = (await library()).videos;
    assert.deepEqual(videos.map((v) => [v.bvid, v.page]).sort(), [
      ["BV1aa411c7mA", 1],
      ["BV1cc411c7mC", 1],
      ["BV1cc411c7mC", 2],
    ]);
    assert.ok(videos.every((v) => v.status === "unreviewed"));
    assert.ok(videos.every((v) => v.source === "subscription:" + sub.id));

    // 刚扫过，没到间隔不会再扫
    assert.equal(await runDueSubscription(db, bilibili.readers), null);

    // 排除一个，再有新投稿；把上次扫描时间往前调，让它到期
    const rejected = videos.find((v) => v.bvid === "BV1aa411c7mA");
    await call("PATCH", "/videos/" + rejected.id, { status: "rejected" });
    bilibili.upload("BV1dd411c7mD", "碧天伴走 KTV");
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    const second = await runDueSubscription(db, bilibili.readers);
    assert.equal(second.created, 1);
    assert.equal(second.known, 3, "已在库按分 P 计数，含已排除的资源");
    videos = (await library()).videos;
    assert.ok(videos.some((v) => v.bvid === "BV1dd411c7mD"));
    assert.equal(
      videos.find((v) => v.bvid === "BV1aa411c7mA").status,
      "rejected",
      "被排除的不会重新收录",
    );

    const [listed] = (await call("GET", "/subscriptions")).body;
    assert.equal(listed.lastError, null);
    assert.equal(listed.lastResult.created, 1);
  } finally {
    await db.end();
  }
});

test("已收录的视频后来加了分 P：下次扫描只补缺的，收全后不再读详情", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  bilibili.upload("BV1aa411c7mA", "群青");
  bilibili.upload("BV1bb411c7mB", "夜に駆ける", 2);
  await call("POST", "/subscriptions", {
    link: "https://space.bilibili.com/101",
  });
  await runDueSubscription(db, bilibili.readers);
  assert.deepEqual(
    (await library()).videos.map((v) => [v.bvid, v.page]).sort(),
    [
      ["BV1aa411c7mA", 1],
      ["BV1bb411c7mB", 1],
      ["BV1bb411c7mB", 2],
    ],
  );

  // 作者给群青加了一 P：下次扫描补收缺的那一 P，只读这一个视频的详情
  bilibili.videos.get("BV1aa411c7mA").parts.push({
    page: 2,
    cid: 2002,
    part: "群青 P2",
    duration: 200,
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const reads = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 1,
    reviewing: 0,
    known: 3,
    failed: 0,
  });
  assert.deepEqual(
    bilibili.videoCalls.slice(reads),
    ["BV1aa411c7mA"],
    "只为缺分 P 的视频读详情",
  );
  let videos = (await library()).videos;
  assert.deepEqual(
    videos
      .filter((v) => v.bvid === "BV1aa411c7mA")
      .map((v) => v.page)
      .sort(),
    [1, 2],
  );

  // 收全了：再扫一次不读任何详情
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const settled = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 0,
    reviewing: 0,
    known: 4,
    failed: 0,
  });
  assert.equal(bilibili.videoCalls.length, settled, "分 P 齐全时不读详情");

  // 忽略掉刚收的那一 P：它算缺，下次扫描收回来
  const ignored = videos.find((v) => v.bvid === "BV1aa411c7mA" && v.page === 2);
  assert.equal(
    (
      await call("POST", "/changes", {
        changes: [{ type: "video.delete", id: ignored.id }],
      })
    ).status,
    200,
  );
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  assert.equal(
    (await runDueSubscription(db, bilibili.readers)).created,
    1,
    "被忽略的分 P 会收回来",
  );
  videos = (await library()).videos;
  assert.deepEqual(
    videos
      .filter((v) => v.bvid === "BV1aa411c7mA")
      .map((v) => v.page)
      .sort(),
    [1, 2],
  );
});

test("列表补收新分 P 时按完整详情校正同一视频的旧分 P，不影响同批的其他视频", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  const first = "BV1aa411c7mA";
  const second = "BV1bb411c7mB";
  bilibili.upload(first, "群青", 2);
  bilibili.upload(second, "夜に駆ける");
  await call("POST", "/subscriptions", { link: "101" });
  await runDueSubscription(db, bilibili.readers);

  const a = bilibili.videos.get(first);
  a.parts = [
    { ...a.parts[1], page: 1 },
    { page: 2, cid: 2002, part: "新伴奏", duration: 180 },
  ];
  bilibili.videos.get(second).parts.push({
    page: 2,
    cid: 3002,
    part: "新伴奏",
    duration: 150,
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  assert.equal((await runDueSubscription(db, bilibili.readers)).created, 2);
  const { videos } = await library();
  const parts = (id) =>
    videos
      .filter((v) => v.bvid === id)
      .sort((a, b) => a.cid - b.cid)
      .map((v) => [v.cid, v.page, v.available]);
  assert.deepEqual(parts(first), [
    [1001, 1, false],
    [1002, 1, true],
    [2002, 2, true],
  ]);
  assert.deepEqual(parts(second), [
    [1001, 1, true],
    [3002, 2, true],
  ]);
});

test("收藏夹缺少时长时按分 P 数补收新增和被忽略的分 P", async (t) => {
  const { db, call, library, bilibili } = await setup({
    favoriteDuration: false,
  });
  t.after(() => db.end());
  bilibili.upload("BV1aa411c7mA", "群青");
  bilibili.upload("BV1bb411c7mB", "夜に駆ける", 2);
  await call("POST", "/subscriptions", {
    link: "https://www.bilibili.com/medialist/detail/ml456",
  });
  await runDueSubscription(db, bilibili.readers);
  assert.equal((await library()).videos.length, 3);

  // 作者给群青加了一 P：分 P 数和库里的条数对不上，只为它读详情
  bilibili.videos.get("BV1aa411c7mA").parts.push({
    page: 2,
    cid: 2002,
    part: "群青 P2",
    duration: 200,
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const reads = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 1,
    reviewing: 0,
    known: 3,
    failed: 0,
  });
  assert.deepEqual(bilibili.videoCalls.slice(reads), ["BV1aa411c7mA"]);

  // 分 P 数对上了：再扫一次不读任何详情
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const settled = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 0,
    reviewing: 0,
    known: 4,
    failed: 0,
  });
  assert.equal(bilibili.videoCalls.length, settled, "分 P 齐全时不读详情");

  // 忽略掉刚收的那一 P：库里少了，下次扫描收回来
  const videos = (await library()).videos;
  const ignored = videos.find((v) => v.bvid === "BV1aa411c7mA" && v.page === 2);
  await call("POST", "/changes", {
    changes: [{ type: "video.delete", id: ignored.id }],
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  assert.equal((await runDueSubscription(db, bilibili.readers)).created, 1);
});

test("收藏夹缺少时长、分 P 数比库里少时不读详情", async (t) => {
  const { db, call, library, bilibili } = await setup({
    favoriteDuration: false,
  });
  t.after(() => db.end());
  bilibili.upload("BV1bb411c7mB", "夜に駆ける", 2);
  await call("POST", "/subscriptions", {
    link: "https://www.bilibili.com/medialist/detail/ml456",
  });
  await runDueSubscription(db, bilibili.readers);
  assert.equal((await library()).videos.length, 2);

  // 作者删掉第 2 P：库里那条只标不可用、不删，条数比列表里的分 P 数多
  bilibili.videos.get("BV1bb411c7mB").parts.pop();
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const reads = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 1,
    created: 0,
    reviewing: 0,
    known: 2,
    failed: 0,
  });
  assert.equal(
    bilibili.videoCalls.length,
    reads,
    "库里的条数不比列表少，不读详情",
  );
});

for (const [kind, link] of [
  ["系列", "https://space.bilibili.com/101/lists/456?type=series"],
  ["收藏夹", "https://www.bilibili.com/medialist/detail/ml456"],
]) {
  test(`${kind}按可用分 P 的总时长发现增删、换版，校正后不重复读详情`, async (t) => {
    const { db, call, library, bilibili } = await setup();
    t.after(() => db.end());
    const id = "BV1aa411c7mA";
    bilibili.upload(id, "群青");
    await call("POST", "/subscriptions", { link });
    const scan = async (reads) => {
      await db.query(
        "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
      );
      const start = bilibili.videoCalls.length;
      const result = await runDueSubscription(db, bilibili.readers);
      assert.equal(result.failed, 0);
      assert.deepEqual(bilibili.videoCalls.slice(start), reads);
      return (await library()).videos
        .sort((a, b) => a.cid - b.cid)
        .map((v) => [v.cid, v.durationSec, v.available]);
    };
    await scan([id]);
    await scan([]);

    const parts = bilibili.videos.get(id).parts;
    parts.push({ page: 2, cid: 2002, part: "伴奏", duration: 190 });
    assert.deepEqual(await scan([id]), [
      [1001, 200, true],
      [2002, 190, true],
    ]);
    await scan([]);

    parts[1] = { ...parts[1], cid: 3003, duration: 120 };
    assert.deepEqual(await scan([id]), [
      [1001, 200, true],
      [2002, 190, false],
      [3003, 120, true],
    ]);
    await scan([]);

    parts.pop();
    assert.deepEqual(await scan([id]), [
      [1001, 200, true],
      [2002, 190, false],
      [3003, 120, false],
    ]);
    await scan([]);

    // 同一 cid 的时长变了也应当一次校正。
    parts[0].duration = 170;
    assert.deepEqual((await scan([id]))[0], [1001, 170, true]);
    await scan([]);
  });
}

test("合集订阅一次读全分 P：读不到合集面板时退回逐页读列表", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  bilibili.upload("BV1aa411c7mA", "群青");
  bilibili.upload("BV1bb411c7mB", "夜に駆ける", 2);
  await call("POST", "/subscriptions", {
    link: "https://space.bilibili.com/101/lists/456?type=season",
  });
  const listed = bilibili.sourceCalls.length;

  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 3,
    reviewing: 0,
    known: 0,
    failed: 0,
  });
  assert.equal(bilibili.seasonCalls.length, 1, "整个合集只读一次");
  assert.equal(bilibili.sourceCalls.length, listed, "不再逐页翻列表");

  // 作者给群青加了一 P：合集面板里就有，下次扫描补收，沿用上次的成员读详情
  bilibili.videos.get("BV1aa411c7mA").parts.push({
    page: 2,
    cid: 2002,
    part: "群青 P2",
    duration: 200,
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const reads = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 1,
    reviewing: 0,
    known: 3,
    failed: 0,
  });
  assert.equal(bilibili.seasonCalls.length, 2);
  assert.equal(
    bilibili.seasonCalls[1],
    "BV1bb411c7mB",
    "记住上次用来读详情的成员",
  );
  assert.deepEqual(bilibili.videoCalls.slice(reads), ["BV1aa411c7mA"]);

  // 收全了：再扫一次不读任何详情
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const settled = bilibili.videoCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 0,
    reviewing: 0,
    known: 4,
    failed: 0,
  });
  assert.equal(bilibili.videoCalls.length, settled, "分 P 齐全时不读详情");

  // 合集面板读不到：退回逐页读列表，计数和结果照旧
  bilibili.seasonBroken.value = true;
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const paged = bilibili.sourceCalls.length;
  assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
    found: 2,
    created: 0,
    reviewing: 0,
    known: 4,
    failed: 0,
  });
  assert.ok(bilibili.sourceCalls.length > paged, "退回逐页读列表");

  // 忽略掉刚收的那一 P：库里少了，下次扫描收回来
  bilibili.seasonBroken.value = false;
  const videos = (await library()).videos;
  const ignored = videos.find((v) => v.bvid === "BV1aa411c7mA" && v.page === 2);
  await call("POST", "/changes", {
    changes: [{ type: "video.delete", id: ignored.id }],
  });
  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  assert.equal((await runDueSubscription(db, bilibili.readers)).created, 1);
});

test("添加后立即停用仍完成首次扫描，按关键词分流后不再定时扫描", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  bilibili.upload("BV1aa411c7mA", "『カラマス』「白線」");
  bilibili.videos.get("BV1aa411c7mA").tags = ["ktv字幕"];
  bilibili.upload("BV1bb411c7mB", "今天的 vlog");
  const { body: sub } = await call("POST", "/subscriptions", {
    link: "https://space.bilibili.com/101",
  });
  const { body: disabled } = await call("PATCH", "/subscriptions/" + sub.id, {
    enabled: false,
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.queuePosition, 1);
  await runDueSubscription(db, bilibili.readers);

  const all = (await library()).videos;
  assert.deepEqual(all.map((v) => [v.bvid, v.status]).sort(), [
    ["BV1aa411c7mA", "unreviewed"],
    ["BV1bb411c7mB", "pending"],
  ]);

  await db.query(
    "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
  );
  const reads = bilibili.sourceCalls.length;
  assert.equal(await runDueSubscription(db, bilibili.readers), null);
  assert.equal(bilibili.sourceCalls.length, reads);
});

test("UP 主列表连续返回可疑空页时保留断点，下轮从原游标补收并读到真正的结尾", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  const first = "BV1aa411c7mA",
    second = "BV1bb411c7mB";
  bilibili.upload(first, "春日影 KTV");
  bilibili.upload(second, "白線 KTV");
  await call("POST", "/subscriptions", { link: "101" });
  let time = Date.now();
  const policy = new BilibiliRequestPolicy({
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  });
  const calls = [];
  const attempts = [];
  let blocked = true;
  const client = createBilibiliClient({
    policy,
    fetcher: withVisitor(async (url) => {
      const cursor = new URL(url).searchParams.get("oid");
      calls.push(cursor);
      if (cursor === "10" && blocked) {
        attempts.push(time);
        return Response.json({
          code: 0,
          data: { media_list: [], has_more: false, total_count: 0 },
        });
      }
      const media_list =
        cursor === null
          ? [{ bv_id: first, id: 10 }]
          : cursor === "10"
            ? [{ bv_id: second, id: 20 }]
            : null;
      return Response.json({
        code: 0,
        data: { media_list, has_more: media_list !== null, total_count: 2 },
      });
    }),
  });
  t.mock.method(upstream, "readSourcePage", client.readSourcePage);
  const readers = { ...bilibili.readers, source: bilibiliReaders.source };
  assert.equal((await runDueSubscription(db, readers)).created, 1);
  assert.deepEqual(calls, [null, "10", "10", "10"]);
  assert.ok(
    attempts[0] < attempts[1] && attempts[1] < attempts[2],
    "重试也要经过节流",
  );
  assert.equal((await call("GET", "/subscriptions")).body[0].lastError, null);

  blocked = false;
  assert.equal((await runDueSubscription(db, readers)).created, 0);
  assert.equal(calls.length, 4, "退避期间不会再请求投稿列表");
  time += 60_000;
  assert.equal((await runDueSubscription(db, readers)).created, 1);
  assert.deepEqual(calls.slice(4), ["10", "20"]);
  assert.deepEqual((await library()).videos.map((v) => v.bvid).sort(), [
    first,
    second,
  ]);
  assert.equal(await runDueSubscription(db, readers), null);
});

test("订阅列表或视频详情受限时保留已经收录的资源，下轮从中断页接着扫", async (t) => {
  const { db, call, library, bilibili } = await setup();
  t.after(() => db.end());
  const ids = [
    "BV1aa411c7mA",
    "BV1bb411c7mB",
    "BV1cc411c7mC",
    "BV1dd411c7mD",
    "BV1ee411c7mE",
  ];
  for (const id of ids.toReversed()) bilibili.upload(id, "卡拉OK");
  await call("POST", "/subscriptions", {
    link: "https://space.bilibili.com/101",
  });
  const { source, video } = bilibili.readers;
  const requests = [];
  const blocked = () =>
    Object.assign(new Error("暂时受限"), { code: "BILIBILI_REQUEST_REJECTED" });
  let blockPage = true,
    blockVideo = true;
  bilibili.readers.source = async (input) => {
    requests.push([input.page, input.after]);
    if (input.page === 2 && blockPage) throw blocked();
    return {
      ...(await source(input)),
      nextSourceCursor: "cursor" + input.page,
    };
  };
  const readVideos = [];
  bilibili.readers.video = async (id) => {
    readVideos.push(id);
    if (blockVideo && id === ids[3]) throw blocked();
    return video(id);
  };
  const scan = () => runDueSubscription(db, bilibili.readers);
  const listed = async () => (await call("GET", "/subscriptions")).body[0];
  assert.equal((await scan()).created, 2);
  assert.equal((await listed()).lastError, null);
  blockPage = false;
  const partial = await scan();
  assert.equal(partial.created, 1);
  assert.equal(partial.failed, 0);
  assert.deepEqual(readVideos, ids.slice(0, 4));
  assert.equal((await listed()).lastError, null);

  const runs = async () =>
    (
      await db.query(
        "SELECT id,status FROM task_runs WHERE kind='subscription' ORDER BY id",
      )
    ).rows;
  const completed = await runs();
  assert.deepEqual(
    completed.map((run) => run.status),
    ["done", "done"],
  );
  // 续扫时第一个待收录的视频仍被拦截，最近动态只保留前两次有进度的扫描。
  assert.equal((await scan()).created, 0);
  assert.deepEqual(await runs(), completed);

  blockVideo = false;
  assert.equal((await scan()).created, 2);
  assert.deepEqual(requests, [
    [1, undefined],
    [2, "cursor1"],
    [2, "cursor1"],
    [2, "cursor1"],
    [2, "cursor1"],
    [3, "cursor2"],
  ]);
  assert.deepEqual((await library()).videos.map((v) => v.bvid).sort(), ids);
  assert.equal(await scan(), null);
});

test("停用后可以取消排队，重新启用后来源读取失败时记下错误", async () => {
  const { db, call, bilibili } = await setup();
  try {
    const { body: sub } = await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    await call("PATCH", "/subscriptions/" + sub.id, { enabled: false });
    const cancelled = await call(
      "POST",
      "/subscriptions/" + sub.id + "/stop",
      {},
    );
    assert.equal(cancelled.body.queuePosition, null);
    assert.equal(await runDueSubscription(db, bilibili.readers), null);
    await call("PATCH", "/subscriptions/" + sub.id, { enabled: true });
    bilibili.readers.source = async () => ({ message: "来源已失效" });
    await runDueSubscription(db, bilibili.readers);
    const [listed] = (await call("GET", "/subscriptions")).body;
    assert.equal(listed.lastError, "来源已失效");
    assert.equal(listed.running, false);
  } finally {
    await db.end();
  }
});

test("失效检查：确定失效的标为不可用但不删除，恢复后标回可用，查不清的不改", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1cc411c7mC", "迷星叫 ニコカラ", 2);
    await call("POST", "/submissions", {
      links: ["BV1aa411c7mA", "BV1cc411c7mC"],
    });
    bilibili.gone.add("BV1aa411c7mA");
    // 插入一个新分 P，原第 1 P 占了被删除的第 2 P 的位置。
    const multi = bilibili.videos.get("BV1cc411c7mC");
    multi.parts = [
      { cid: 1010, page: 1, part: "新歌", duration: 200 },
      { ...multi.parts[0], page: 2 },
    ];
    await ageAll(db);
    await check(db, bilibili.readers);
    const state = async () =>
      Object.fromEntries(
        (await library()).videos.map((v) => [
          v.bvid + "#" + v.cid,
          [v.page, v.available],
        ]),
      );
    assert.deepEqual(await state(), {
      "BV1aa411c7mA#1001": [1, false],
      "BV1cc411c7mC#1001": [2, true],
      "BV1cc411c7mC#1002": [2, false],
      // 新出现的 1010 库里没有，顺手收进来
      "BV1cc411c7mC#1010": [1, true],
    });
    bilibili.gone.delete("BV1aa411c7mA");
    await ageAll(db);
    await check(db, bilibili.readers);
    assert.deepEqual((await state())["BV1aa411c7mA#1001"], [1, true]);
    bilibili.readers.availability = async () => ({ status: "unknown" });
    await ageAll(db);
    await check(db, bilibili.readers);
    assert.deepEqual(
      (await state())["BV1aa411c7mA#1001"],
      [1, true],
      "查不清时不改",
    );
  } finally {
    await db.end();
  }
});

test("订阅一个视频的分 P：默认用视频标题命名；之后只收新追加的分 P，被排除过的不再收", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.videos.set(
      "BV1gg411c7mG",
      video("BV1gg411c7mG", "纯k投屏合集", 2),
    );
    const created = await call("POST", "/subscriptions", {
      link: "https://www.bilibili.com/video/BV1gg411c7mG/?p=2",
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(
      [created.body.kind, created.body.target, created.body.name],
      ["video", "BV1gg411c7mG", "纯k投屏合集"],
    );
    assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
      found: 2,
      created: 2,
      reviewing: 2,
      known: 0,
      failed: 0,
    });
    const first = (await library()).videos.find((v) => v.page === 1);
    await call("PATCH", "/videos/" + first.id, { status: "rejected" });
    // UP 主在同一个视频里追加了第 3 P
    bilibili.videos.get("BV1gg411c7mG").parts.push({
      page: 3,
      cid: 1003,
      part: "新加的一首",
      duration: 200,
    });
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
      found: 3,
      created: 1,
      reviewing: 1,
      known: 2,
      failed: 0,
    });
    const parts = (await library()).videos
      .filter((v) => v.bvid === "BV1gg411c7mG")
      .map((v) => [v.page, v.status])
      .sort();
    assert.deepEqual(parts, [
      [1, "rejected"],
      [2, "unreviewed"],
      [3, "unreviewed"],
    ]);
  } finally {
    await db.end();
  }
});

// 下面用「全部都报失效」的假 B 站跑一次失效检查，看哪些被标为不可用，
// 就能知道这次检查查了谁。
const allGone = async () => ({ status: "gone", reason: "视频已失效" });
const unavailable = async (library) =>
  (await library()).videos
    .filter((v) => !v.available)
    .map((v) => v.bvid)
    .sort();

test("失效检查只查超过复查间隔的资源；刚收录的已经确认过，不在其中", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    await call("POST", "/changes", {
      changes: [
        {
          type: "video.create",
          id: "v_old",
          data: { bvid: "BV1oo411c7mO", cid: 1001, title: "很早手动加的" },
        },
      ],
    });
    await ageAll(db);
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    await call("POST", "/submissions", { links: ["BV1aa411c7mA"] });
    bilibili.readers.availability = allGone;
    await check(db, bilibili.readers);
    assert.deepEqual(await unavailable(library), ["BV1oo411c7mO"]);
  } finally {
    await db.end();
  }
});

test("订阅列表里出现的视频算作刚确认过，失效检查不再查它", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1bb411c7mB", "迷星叫 卡拉OK");
    await call("POST", "/submissions", {
      links: ["BV1aa411c7mA", "BV1bb411c7mB"],
    });
    await ageAll(db);
    // 订阅列表里只出现 A
    bilibili.readers.source = async ({ page }) => ({
      page,
      finished: true,
      items: [{ bvid: "BV1aa411c7mA", title: "春日影 卡拉OK" }],
    });
    await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    await runDueSubscription(db, bilibili.readers);
    bilibili.readers.availability = allGone;
    await check(db, bilibili.readers);
    assert.deepEqual(await unavailable(library), ["BV1bb411c7mB"]);
  } finally {
    await db.end();
  }
});

test("订阅列表里显示失效的资源清掉检查时间，下一轮失效检查最先查它；不可用和已排除的不动", async () => {
  for (const kind of ["uploader", "season"]) {
    const { db, call, library, bilibili } = await setup();
    try {
      const ids = {
        A: "BV1aa411c7mA",
        B: "BV1bb411c7mB",
        C: "BV1cc411c7mC",
        D: "BV1dd411c7mD",
      };
      for (const [name, bvid] of Object.entries(ids))
        bilibili.upload(bvid, name + " 卡拉OK");
      await call("POST", "/submissions", { links: Object.values(ids) });
      await db.query(
        "UPDATE videos SET available=false,unavailable_reason='视频已失效' WHERE bvid=$1",
        [ids.C],
      );
      await db.query("UPDATE videos SET status='rejected' WHERE bvid=$1", [
        ids.D,
      ]);
      // 都刚检查过：不改的话一个都不到复查时间
      await db.query("UPDATE videos SET checked_at=now()");
      const before = (await library()).videos.length;
      // 列表里只有 A 正常；B、C、D 和库里没有的 E 都显示失效
      const items = [
        { bvid: ids.A, title: "A 卡拉OK" },
        ...[ids.B, ids.C, ids.D, "BV1ee411c7mE"].map((bvid) => ({
          bvid,
          title: "已失效视频",
          unavailable: true,
        })),
      ];
      if (kind === "uploader")
        bilibili.readers.source = async ({ page }) => ({
          page,
          finished: true,
          items,
        });
      else
        bilibili.readers.collection = async () => ({
          items,
          page: 1,
          total: items.length,
          finished: true,
        });
      await call("POST", "/subscriptions", {
        link:
          kind === "uploader"
            ? "https://space.bilibili.com/101"
            : "https://space.bilibili.com/101/lists/456?type=season",
      });
      assert.deepEqual(
        await runDueSubscription(db, bilibili.readers),
        { found: 1, created: 0, reviewing: 0, known: 1, failed: 0 },
        "失效条目不收录、不计数",
      );
      const { rows } = await db.query(
        "SELECT bvid,checked_at IS NULL AS cleared FROM videos ORDER BY bvid",
      );
      assert.deepEqual(
        rows.map((row) => [row.bvid, row.cleared]),
        [
          [ids.A, false],
          [ids.B, true],
          [ids.C, false],
          [ids.D, false],
        ],
        kind,
      );
      assert.equal((await library()).videos.length, before);
      // 扫描本身不改可用状态；失效检查读详情确认后才标为不可用
      assert.equal(
        (await library()).videos.find((v) => v.bvid === ids.B).available,
        true,
      );
      bilibili.readers.availability = allGone;
      await check(db, bilibili.readers);
      assert.deepEqual(await unavailable(library), [ids.B, ids.C], kind);
    } finally {
      await db.end();
    }
  }
});

test("一次失效检查把到期的资源全部查完；没到运行间隔不会再跑，手动可以立即跑", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    const changes = Array.from({ length: 12 }, (_, i) => ({
      type: "video.create",
      id: "v_n" + i,
      data: {
        bvid: "BV1" + String(i).padStart(2, "0") + "x411c7m",
        cid: 1001 + i,
        title: "曲 " + i,
      },
    }));
    await call("POST", "/changes", { changes });
    await ageAll(db);
    bilibili.readers.availability = allGone;
    const first = await runAvailability(db, bilibili.readers);
    assert.equal(first.ran, true);
    assert.equal(first.status.checked, 12);
    assert.equal((await unavailable(library)).length, 12);
    assert.ok(first.status.lastFinishedAt);
    // 再次到期，但刚查完，还没到运行间隔（设置里最短也是 1 小时）
    await ageAll(db);
    assert.equal((await runAvailability(db, bilibili.readers)).ran, false);
    assert.equal(
      (await runAvailability(db, bilibili.readers, { force: true })).ran,
      true,
    );
    const maintenance = (await call("GET", "/maintenance")).body;
    assert.equal(maintenance.status.checked, 12);
    assert.equal(maintenance.status.runningSince, null);
  } finally {
    await db.end();
  }
});

test("失效检查遇到上游拦截时保留进度，下轮立即重查当前视频", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  const ids = ["BV1aa411c7mA", "BV1bb411c7mB", "BV1cc411c7mC"];
  await call("POST", "/changes", {
    changes: ids.map((bvid, i) => ({
      type: "video.create",
      id: "v_retry" + i,
      data: { bvid, cid: 100 + i, title: "曲" + i },
    })),
  });
  await ageAll(db);
  const calls = [];
  let blocked = true;
  t.mock.method(upstream, "videoDetails", async (bvid) => {
    calls.push(bvid);
    if (blocked && bvid === ids[1])
      throw Object.assign(new Error("视频详情暂时受限"), {
        code: "BILIBILI_REQUEST_REJECTED",
      });
    return {
      code: 0,
      data: { pages: [{ page: 1, cid: 100 + ids.indexOf(bvid) }] },
    };
  });
  const { status } = await check(db, bilibiliReaders);
  assert.equal(status.processed, 1);
  assert.equal(status.unknown, 0);
  assert.deepEqual(calls, ids.slice(0, 2));
  blocked = false;
  const next = await runAvailability(db, bilibiliReaders);
  assert.equal(next.status.processed, 3);
  assert.equal(next.status.changed, 0);
  assert.deepEqual(calls, [ids[0], ids[1], ids[1], ids[2]]);
});

test("连续查不清就暂停，暂停期间不继续；查不清的资源不会被改动", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    const changes = Array.from({ length: 8 }, (_, i) => ({
      type: "video.create",
      id: "v_u" + i,
      data: { bvid: "BV1" + i + "0x411c7m", cid: 1001 + i, title: "曲 " + i },
    }));
    await call("POST", "/changes", { changes });
    await ageAll(db);
    bilibili.readers.availability = async () => ({ status: "unknown" });
    const result = await check(db, bilibili.readers);
    assert.ok(result.status.pausedUntil, "暂停到某个时间");
    assert.equal(result.status.unknown, 5);
    assert.ok(result.status.runningSince, "这次检查还没完成");
    assert.equal((await runAvailability(db, bilibili.readers)).ran, false);
    assert.deepEqual(await unavailable(library), []);
  } finally {
    await db.end();
  }
});

// 设计要求：UP 主订阅平时只读最新几页，每隔「完整扫描频率」次完整读一遍来源列表。
// 这里断言读了哪几页，因为读几页本身就是要求。
test("每隔设定次数做一次完整扫描，其余只读到没有新视频的那页", async () => {
  const { db, call, bilibili } = await setup();
  try {
    for (let i = 0; i < 6; i++)
      bilibili.upload(`BV1${i}${i}411c7m${i}`, "曲" + i + " 卡拉OK");
    await call("PATCH", "/maintenance", { fullScanEvery: 3 });
    await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    const rescan = async () => {
      bilibili.sourceCalls.length = 0;
      await db.query(
        "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
      );
      await runDueSubscription(db, bilibili.readers);
      return [...bilibili.sourceCalls];
    };
    assert.deepEqual(await rescan(), [1, 2, 3], "第一次完整扫描");
    assert.deepEqual(await rescan(), [1]);
    assert.deepEqual(await rescan(), [1]);
    assert.deepEqual(await rescan(), [1, 2, 3], "第 3 次之后完整扫描一次");
    assert.deepEqual(await rescan(), [1]);
  } finally {
    await db.end();
  }
});

test("维护设置只有管理员能改，超出范围的值被拒绝", async () => {
  const { db, call } = await setup();
  try {
    assert.equal(
      (
        await call(
          "PATCH",
          "/maintenance",
          { recheckHours: 72 },
          "member-token",
        )
      ).status,
      403,
    );
    assert.equal(
      (await call("PATCH", "/maintenance", { checkIntervalHours: 0 })).status,
      400,
    );
    assert.ok(
      (await call("GET", "/maintenance")).body.settings.checkIntervalHours > 0,
      "被拒绝的值不会写进设置",
    );
    const updated = await call("PATCH", "/maintenance", { recheckHours: 72 });
    assert.equal(updated.body.settings.recheckHours, 72);
  } finally {
    await db.end();
  }
});

test("视频订阅按 cid 更新分 P：删除中间一 P 后，后一 P 移到它的位置仍然可用", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.videos.set(
      "BV1gg411c7mG",
      video("BV1gg411c7mG", "纯k投屏合集", 3),
    );
    await call("POST", "/subscriptions", { link: "BV1gg411c7mG" });
    await runDueSubscription(db, bilibili.readers);
    const multi = bilibili.videos.get("BV1gg411c7mG");
    multi.parts = [multi.parts[0], { ...multi.parts[2], page: 2 }];
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    await runDueSubscription(db, bilibili.readers);
    const parts = (await library()).videos
      .filter((v) => v.bvid === "BV1gg411c7mG")
      .sort((a, b) => a.cid - b.cid)
      .map((v) => [v.cid, v.page, v.available]);
    assert.deepEqual(parts, [
      [1001, 1, true],
      [1002, 2, false],
      [1003, 2, true],
    ]);
  } finally {
    await db.end();
  }
});

test("机器收录时不像卡拉 OK 的先待确认、不显示：要标题、分 P 标题或 B 站标签里有关键词且时长正常；关联到歌不算数", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    await call("POST", "/changes", {
      changes: [
        {
          type: "song.create",
          id: "s_haru",
          data: { title: "春日影", artists: ["MyGO!!!!!"] },
        },
      ],
    });
    const upload = (bvid, title, { tags = [], duration = 200 } = {}) => {
      bilibili.upload(bvid, title);
      Object.assign(bilibili.videos.get(bvid), { tags });
      bilibili.videos.get(bvid).parts[0].duration = duration;
    };
    upload("BV1aa411c7mA", "春日影 MyGO!!!!! 卡拉OK");
    upload("BV1bb411c7mB", "【AMV】春日影 MyGO!!!!!");
    upload("BV1cc411c7mC", "春日影 MyGO!!!!! 伴奏字幕", {
      tags: ["MyGO!!!!!"],
    });
    bilibili.videos.get("BV1cc411c7mC").parts[0].part = "カラオケ";
    upload("BV1dd411c7mD", "春日影 ニコカラ 试看", { duration: 15 });
    upload("BV1ee411c7mE", "ニコカラ 合集 三小时", { duration: 3 * 3600 });
    await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    await runDueSubscription(db, bilibili.readers);

    const all = (await library()).videos;
    const of = (bvid) => all.find((v) => v.bvid === bvid);
    assert.deepEqual(all.map((v) => [v.bvid, v.status]).sort(), [
      ["BV1aa411c7mA", "unreviewed"],
      ["BV1bb411c7mB", "pending"],
      ["BV1cc411c7mC", "unreviewed"],
      ["BV1dd411c7mD", "pending"],
      ["BV1ee411c7mE", "pending"],
    ]);
    assert.equal(of("BV1bb411c7mB").songId, "s_haru", "照常关联，只是不显示");
    assert.deepEqual(of("BV1cc411c7mC").sourceTags, ["MyGO!!!!!"]);

    const visible = async () =>
      (await call("GET", "/library", undefined, null)).body.videos
        .map((v) => v.bvid)
        .sort();
    assert.deepEqual(await visible(), ["BV1aa411c7mA", "BV1cc411c7mC"]);

    const pending = of("BV1bb411c7mB");
    assert.equal(
      (
        await call(
          "PATCH",
          "/videos/" + pending.id,
          { status: "reviewed" },
          "member-token",
        )
      ).status,
      200,
      "已绑定的普通账号可以确认",
    );
    assert.ok((await visible()).includes("BV1bb411c7mB"), "确认后显示");
    assert.equal(
      (await call("PATCH", "/songs/s_haru", { status: "pending" })).status,
      400,
      "歌曲没有待确认状态",
    );
  } finally {
    await db.end();
  }
});

test("失效检查读到库里缺的分 P 就顺手收录，齐全时不读详情，忽略的分 P 会收回", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.upload("BV1cc411c7mC", "迷星叫 ニコカラ", 2);
    await call("POST", "/submissions", { links: ["BV1cc411c7mC"] });
    const parts = bilibili.videos.get("BV1cc411c7mC").parts;
    parts.push({ page: 3, cid: 1003, part: "作者新加的一 P", duration: 200 });
    const state = async () =>
      Object.fromEntries(
        (await library()).videos
          .filter((v) => v.bvid === "BV1cc411c7mC")
          .map((v) => [Number(v.cid), [v.page, v.source]]),
      );
    await ageAll(db);
    const reads = bilibili.videoCalls.length;
    const { status } = await check(db, bilibili.readers);
    assert.equal(status.created, 1);
    assert.equal(status.reviewing, 1);
    assert.deepEqual(await state(), {
      1001: [1, "submission"],
      1002: [2, "submission"],
      1003: [3, "availability"],
    });
    assert.ok(bilibili.videoCalls.length > reads, "收录时照常读一次详情");

    // 齐全了就不读详情
    await ageAll(db);
    const settled = bilibili.videoCalls.length;
    await check(db, bilibili.readers);
    assert.equal(bilibili.videoCalls.length, settled, "分 P 齐全时不读详情");

    // 忽略掉刚收的那一 P：库里少了，下次检查收回来
    const row = (await library()).videos.find(
      (v) => v.bvid === "BV1cc411c7mC" && Number(v.cid) === 1003,
    );
    await call("POST", "/changes", {
      changes: [{ type: "video.delete", id: row.id }],
    });
    await ageAll(db);
    await check(db, bilibili.readers);
    assert.equal((await state())[1003][1], "availability", "忽略的分 P 会收回");

    // 排除掉的分 P 不算缺：这一轮不读详情，也不会被收回
    const victim = (await library()).videos.find(
      (v) => v.bvid === "BV1cc411c7mC" && Number(v.cid) === 1002,
    );
    await call("PATCH", "/videos/" + victim.id, { status: "rejected" });
    await ageAll(db);
    const excluded = bilibili.videoCalls.length;
    await check(db, bilibili.readers);
    assert.equal(
      bilibili.videoCalls.length,
      excluded,
      "排除的分 P 不算缺，不读详情",
    );
    const kept = (await library()).videos.find(
      (v) => v.bvid === "BV1cc411c7mC" && Number(v.cid) === 1002,
    );
    assert.deepEqual(
      [kept.id, kept.status],
      [victim.id, "rejected"],
      "排除的分 P 不会被收回",
    );

    // 受限时这一轮停下，什么都不改
    parts.push({ page: 4, cid: 1004, part: "又加了一 P", duration: 200 });
    bilibili.readers.availability = async () => ({ status: "limited" });
    await ageAll(db);
    await check(db, bilibili.readers);
    assert.equal((await state())[1004], undefined, "受限时不收录，下轮再来");
  } finally {
    await db.end();
  }
});
