// 订阅与失效检查的行为检查：B 站用假数据，数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import {
  checkAvailability,
  runDueSubscription,
} from "../../dist/modules/subscriptions/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

const video = (bvid, title, pages = 1) => ({
  bvid,
  title,
  author: "字幕组",
  uploaderId: "101",
  videoWeight: 1,
  parts: Array.from({ length: pages }, (_, i) => ({
    page: i + 1,
    part: pages > 1 ? title + " P" + (i + 1) : "",
    duration: 200,
  })),
});

/** 假的 B 站：UP 主投稿按页返回（最新在前），可以往最前面加新投稿 */
function fakeBilibili() {
  const videos = new Map();
  let uploads = [];
  const gone = new Set();
  const sourceCalls = [];
  const add = (bvid, title, pages) =>
    videos.set(bvid, video(bvid, title, pages));
  return {
    videos,
    gone,
    sourceCalls,
    upload(bvid, title, pages) {
      add(bvid, title, pages);
      uploads = [{ bvid, title }, ...uploads];
    },
    readers: {
      async video(id) {
        if (!videos.has(id)) throw new Error("视频不存在");
        return videos.get(id);
      },
      async source({ page }) {
        sourceCalls.push(page);
        const size = 2;
        const items = uploads.slice((page - 1) * size, page * size);
        return { page, items, finished: page * size >= uploads.length };
      },
      async availability(bvid) {
        if (gone.has(bvid)) return { status: "gone", reason: "视频已失效" };
        const known = videos.get(bvid);
        return known
          ? { status: "ok", pages: known.parts.map((part) => part.page) }
          : { status: "unknown" };
      },
    },
  };
}

async function setup() {
  const db = await openTestDatabase();
  for (const [name, role, token] of [
    ["admin", "admin", "admin-token"],
    ["member", "user", "member-token"],
  ]) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,$2,false,$3)",
      [id, name, role],
    );
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(token), id],
    );
  }
  const bilibili = fakeBilibili();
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
    assert.equal(created.body.keywordFilter, true, "UP 主默认只收卡拉 OK 视频");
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

test("扫描 UP 主：只收卡拉 OK 视频，写成未审核；之后只收新投稿，已在库里的（含被拒绝的）不再收录", async () => {
  const { db, call, library, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1bb411c7mB", "今天的 vlog");
    bilibili.upload("BV1cc411c7mC", "迷星叫 ニコカラ", 2);
    const { body: sub } = await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });

    const first = await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(first, {
      found: 3,
      created: 3,
      known: 0,
      skipped: 1,
      failed: 0,
    });
    let videos = (await library()).videos;
    assert.deepEqual(videos.map((v) => [v.bvid, v.page]).sort(), [
      ["BV1aa411c7mA", 1],
      ["BV1cc411c7mC", 1],
      ["BV1cc411c7mC", 2],
    ]);
    assert.ok(videos.every((v) => v.review === "unreviewed"));
    assert.ok(videos.every((v) => v.source === "subscription:" + sub.id));

    // 刚扫过，没到间隔不会再扫
    assert.equal(await runDueSubscription(db, bilibili.readers), null);

    // 拒绝一个，再有新投稿；把上次扫描时间往前调，让它到期
    const rejected = videos.find((v) => v.bvid === "BV1aa411c7mA");
    await call("PATCH", "/videos/" + rejected.id, { review: "rejected" });
    bilibili.upload("BV1dd411c7mD", "碧天伴走 KTV");
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    const second = await runDueSubscription(db, bilibili.readers);
    assert.equal(second.created, 1);
    videos = (await library()).videos;
    assert.ok(videos.some((v) => v.bvid === "BV1dd411c7mD"));
    assert.equal(
      videos.find((v) => v.bvid === "BV1aa411c7mA").review,
      "rejected",
      "被拒绝的不会重新收录",
    );

    const [listed] = (await call("GET", "/subscriptions")).body;
    assert.equal(listed.lastError, null);
    assert.equal(listed.lastResult.created, 1);
  } finally {
    await db.end();
  }
});

// 设计要求：UP 主投稿最新在前，第一次完整扫过之后，再扫只读到没有新视频的那一页，
// 不把整个投稿列表重读一遍（少打 B 站、扫得快）。这里断言读了哪几页，因为这本身就是要求。
test("完整扫过一次后，UP 主订阅读到没有新视频的那页就停", async () => {
  const { db, call, bilibili } = await setup();
  try {
    for (let i = 0; i < 6; i++)
      bilibili.upload(`BV1${i}${i}411c7m${i}`, "曲" + i + " 卡拉OK");
    await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(bilibili.sourceCalls, [1, 2, 3]);
    bilibili.sourceCalls.length = 0;
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(bilibili.sourceCalls, [1]);
  } finally {
    await db.end();
  }
});

test("停用的订阅不会被扫描；来源读取失败时记下错误", async () => {
  const { db, call, bilibili } = await setup();
  try {
    const { body: sub } = await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
    });
    await call("PATCH", "/subscriptions/" + sub.id, { enabled: false });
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
    // 第 2 P 被 UP 主删掉了
    bilibili.videos.get("BV1cc411c7mC").parts.pop();
    await checkAvailability(db, bilibili.readers, { batch: 10 });
    const state = async () =>
      Object.fromEntries(
        (await library()).videos.map((v) => [
          v.bvid + "#" + v.page,
          v.available,
        ]),
      );
    assert.deepEqual(await state(), {
      "BV1aa411c7mA#1": false,
      "BV1cc411c7mC#1": true,
      "BV1cc411c7mC#2": false,
    });
    bilibili.gone.delete("BV1aa411c7mA");
    await checkAvailability(db, bilibili.readers, { batch: 10 });
    assert.equal((await state())["BV1aa411c7mA#1"], true);
    bilibili.readers.availability = async () => ({ status: "unknown" });
    await checkAvailability(db, bilibili.readers, { batch: 10 });
    assert.equal((await state())["BV1aa411c7mA#1"], true, "查不清时不改");
  } finally {
    await db.end();
  }
});

test("订阅一个视频的分 P：默认用视频标题命名；之后只收新追加的分 P，被拒绝过的不再收", async () => {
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
      [
        created.body.kind,
        created.body.target,
        created.body.name,
        created.body.keywordFilter,
      ],
      ["video", "BV1gg411c7mG", "纯k投屏合集", false],
    );
    assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
      found: 2,
      created: 2,
      known: 0,
      skipped: 0,
      failed: 0,
    });
    const first = (await library()).videos.find((v) => v.page === 1);
    await call("PATCH", "/videos/" + first.id, { review: "rejected" });
    // UP 主在同一个视频里追加了第 3 P
    bilibili.videos.get("BV1gg411c7mG").parts.push({
      page: 3,
      part: "新加的一首",
      duration: 200,
    });
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    assert.deepEqual(await runDueSubscription(db, bilibili.readers), {
      found: 3,
      created: 1,
      known: 2,
      skipped: 0,
      failed: 0,
    });
    const parts = (await library()).videos
      .filter((v) => v.bvid === "BV1gg411c7mG")
      .map((v) => [v.page, v.review])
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
