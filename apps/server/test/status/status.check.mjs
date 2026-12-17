// 状态页的行为检查：公开可读、按身份隐藏细节，订阅扫描 / 失效检查 / 手动添加都留下运行记录。
// B 站用假数据，数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { runAvailability } from "../../dist/modules/subscriptions/availability.js";
import {
  runDueSubscription,
  startBackgroundJobs,
} from "../../dist/modules/subscriptions/service.js";
import { closeInterruptedRuns } from "../../dist/modules/status/runs.js";
import { forgetSiteStatus } from "../../dist/modules/status/service.js";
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
    cid: 1001 + i,
    part: pages > 1 ? title + " P" + (i + 1) : "",
    duration: 200,
  })),
});

function fakeBilibili() {
  const videos = new Map();
  let uploads = [];
  const gone = new Set();
  let sourceError = null;
  return {
    gone,
    failSource(message) {
      sourceError = message;
    },
    upload(bvid, title, pages) {
      videos.set(bvid, video(bvid, title, pages));
      uploads = [{ bvid, title }, ...uploads];
    },
    readers: {
      async video(id) {
        if (!videos.has(id)) throw new Error("视频不存在");
        return videos.get(id);
      },
      async source({ page }) {
        if (sourceError) throw new Error(sourceError);
        const items = uploads.slice((page - 1) * 2, page * 2);
        return { page, items, finished: page * 2 >= uploads.length };
      },
      async availability(bvid) {
        if (this.offline) return { status: "unknown" };
        if (gone.has(bvid)) return { status: "gone", reason: "视频已失效" };
        const known = videos.get(bvid);
        return known
          ? { status: "ok", pages: known.parts }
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
  const bilibili = fakeBilibili();
  const api = createTestApp(db, { readers: bilibili.readers });
  const call = async (method, url, body, token = "admin-token") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(token ? { Cookie: "__Host-atlas_session=" + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  // 状态有几秒缓存；测试里每次都读最新的
  const status = async (token) => {
    forgetSiteStatus();
    const response = await call("GET", "/status", undefined, token);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  };
  return { db, call, status, bilibili };
}

test("状态页不登录也能看：曲库概况按审核、报错、可用性分别计数，人声分布只算曲库里显示的资源", async () => {
  const { db, call, status, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1bb411c7mB", "迷星叫 卡拉OK", 2);
    bilibili.upload("BV1cc411c7mC", "碧天伴走 卡拉OK");
    bilibili.upload("BV1dd411c7mD", "今天的 vlog");
    await call("POST", "/submissions", {
      links: ["BV1aa411c7mA", "BV1bb411c7mB", "BV1cc411c7mC"],
      reviewed: true,
    });
    await call("POST", "/submissions", { links: ["BV1dd411c7mD"] });
    const { videos } = (await call("GET", "/library?all=1")).body;
    const id = (bvid, page = 1) =>
      videos.find((v) => v.bvid === bvid && v.page === page).id;
    await call("PATCH", "/videos/" + id("BV1aa411c7mA"), { vocal: "on" });
    await call("PATCH", "/videos/" + id("BV1cc411c7mC"), {
      status: "rejected",
      vocal: "off",
    });
    // 模拟订阅收录（机器判断）的资源：等人确认
    await db.query(
      "UPDATE videos SET status='unreviewed' WHERE bvid='BV1bb411c7mB'",
    );
    // 模拟订阅收录时判断不像卡拉 OK 的资源：待确认，不算进曲库的资源数
    await db.query(
      "UPDATE videos SET status='pending' WHERE bvid='BV1dd411c7mD'",
    );
    await call(
      "POST",
      "/reports",
      { videoId: id("BV1aa411c7mA"), kind: "dead_link" },
      "member-token",
    );
    await call("PATCH", "/videos/" + id("BV1bb411c7mB", 2), {
      available: false,
    });

    const { catalog, service, bilibili: access } = await status(null);
    assert.deepEqual(catalog, {
      songs: 0,
      videos: 3,
      recent: 3,
      pending: 1,
      unreviewed: 2,
      reported: 1,
      reviewTotal: 4,
      unavailable: 1,
      excluded: 1,
      dueForCheck: 0,
      vocalOn: 1,
      vocalOff: 0,
      vocalUnknown: 2,
    });
    assert.equal(service.readOnly, false);
    assert.equal(access.state, "ok");
  } finally {
    await db.end();
  }
});

test("审核角标数 reviewTotal 统计待入库、待审核与未处理报错涉及的非排除资源，重叠去重", async () => {
  const { db, call, status } = await setup();
  try {
    const ids = {};
    for (const [key, value, bvid] of [
      ["pending", "pending", "BV1pa411c7mA"],
      ["unreviewed", "unreviewed", "BV1ub411c7mB"],
      ["reviewedReported", "reviewed", "BV1rc411c7mC"],
      ["unreviewedReported", "unreviewed", "BV1ud411c7mD"],
      ["pendingReported", "pending", "BV1pe411c7mE"],
      ["rejectedReported", "rejected", "BV1rf411c7mF"],
      ["reviewedResolved", "reviewed", "BV1rg411c7mG"],
    ]) {
      const created = await call("POST", "/changes", {
        changes: [
          {
            type: "video.create",
            id: "v_" + key,
            data: {
              bvid,
              cid: 1001,
              title: key + " 卡拉OK",
              status: value,
            },
          },
        ],
      });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      ids[key] = "v_" + key;
    }
    for (const key of [
      "reviewedReported",
      "unreviewedReported",
      "pendingReported",
      "rejectedReported",
      "reviewedResolved",
    ]) {
      const reported = await call(
        "POST",
        "/reports",
        { videoId: ids[key], kind: "other" },
        "member-token",
      );
      assert.equal(reported.status, 200, JSON.stringify(reported.body));
    }
    const resolved = await call("POST", "/reports/resolve", {
      videoIds: [ids.reviewedResolved],
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));

    // 待入库 2（其中一个同时被报错）、待审核 2（其中一个同时被报错）、
    // 已审核且被报错 1；已排除但被报错与已处理报错的都已审核资源不计
    const { catalog } = await status();
    assert.equal(catalog.pending, 2);
    assert.equal(catalog.unreviewed, 2);
    assert.equal(catalog.reported, 3);
    assert.equal(catalog.reviewTotal, 5);
  } finally {
    await db.end();
  }
});

test("手动添加直接通过时，每个新获取的分 P 都计入新收录", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  bilibili.upload("BV1aa411c7mA", "春日影", 2);
  await call("POST", "/submissions", {
    links: ["BV1aa411c7mA"],
    reviewed: true,
  });
  const [run] = (await status(null)).recent;
  assert.equal(run.progress.created, 2);
  assert.equal(run.progress.reviewing, run.progress.created);
});

test("同一个人连续手动添加合并成一条动态；访客看不到是谁添加的，明细里能看到收了哪些", async () => {
  const { db, call, status, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1bb411c7mB", "迷星叫 卡拉OK", 2);
    await call("POST", "/submissions", {
      links: ["BV1aa411c7mA"],
      reviewed: true,
    });
    await call("POST", "/submissions", {
      links: ["BV1bb411c7mB", "BV1aa411c7mA", "BV1zz411c7mZ"],
    });

    const [run, ...others] = (await status("admin-token")).recent;
    assert.equal(others.length, 0, "两次提交合并成一条");
    assert.equal(run.kind, "submission");
    assert.equal(run.label, "admin");
    assert.deepEqual(run.progress, {
      created: 3,
      reviewing: 3,
      known: 1,
      excluded: 0,
      failed: 1,
    });
    assert.equal(run.videoCount, 3);

    const visitor = (await status(null)).recent[0];
    assert.equal(visitor.label, null, "访客看不到提交人");

    const detail = (
      await call("GET", "/status/runs/" + run.id, undefined, null)
    ).body;
    assert.deepEqual(
      detail.videos.map((v) => [v.bvid, v.page]),
      [
        ["BV1aa411c7mA", 1],
        ["BV1bb411c7mB", 1],
        ["BV1bb411c7mB", 2],
      ],
    );
    assert.equal(
      (await call("GET", "/status/runs/999", undefined, null)).status,
      404,
    );
  } finally {
    await db.end();
  }
});

test("订阅扫描留下记录：成功的带进度与收录的资源，失败的只有管理员能看到原因", async () => {
  const { db, call, status, bilibili } = await setup();
  try {
    bilibili.upload("BV1aa411c7mA", "春日影 卡拉OK");
    bilibili.upload("BV1bb411c7mB", "今天的 vlog");
    bilibili.upload("BV1cc411c7mC", "迷星叫 ニコカラ");
    bilibili.upload("BV1dd411c7mD", "已有资源 卡拉OK");
    await call("POST", "/submissions", { links: ["BV1dd411c7mD"] });
    await call("POST", "/subscriptions", {
      link: "https://space.bilibili.com/101",
      name: "字幕组甲",
    });
    await runDueSubscription(db, bilibili.readers);
    let [run] = (await status(null)).recent;
    assert.equal(run.kind, "subscription");
    assert.equal(run.label, "字幕组甲");
    assert.equal(run.status, "done");
    assert.deepEqual(run.progress, {
      full: true,
      pages: 2,
      found: 4,
      created: 3,
      reviewing: 2,
      known: 1,
      failed: 0,
    });
    assert.equal(run.videoCount, 3);

    bilibili.failSource("B 站返回 412");
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    await runDueSubscription(db, bilibili.readers);
    [run] = (await status(null)).recent;
    assert.equal(run.status, "failed");
    assert.equal(run.error, "", "访客只知道失败了");
    [run] = (await status("admin-token")).recent;
    assert.equal(run.error, "B 站返回 412");
    assert.deepEqual((await status(null)).running, []);
  } finally {
    await db.end();
  }
});

test("停止扫描保留同一批已经收录的资源，停止后可以再次手动扫描", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  bilibili.upload("BV1bb411c7mB", "第二首 KTV");
  bilibili.upload("BV1aa411c7mA", "第一首 KTV");
  const { body: sub } = await call("POST", "/subscriptions", { link: "101" });
  const url = "/subscriptions/" + sub.id;
  const second = Promise.withResolvers();
  const read = bilibili.readers.video;
  bilibili.readers.video = async (id, signal) => {
    if (id === "BV1bb411c7mB") {
      second.resolve();
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
    }
    return read(id);
  };
  await call("POST", url + "/run", {});
  await second.promise;
  assert.equal(
    (await call("POST", url + "/stop", {}, "member-token")).status,
    403,
  );
  const stopped = await call("POST", url + "/stop", {});
  assert.equal(stopped.body.running, false);
  assert.equal(stopped.body.lastStopped, true);
  assert.equal(stopped.body.lastError, null);
  assert.equal((await call("POST", url + "/stop", {})).status, 200);
  const current = await status();
  assert.equal(current.running.length, 0);
  assert.equal(current.recent[0].status, "stopped");
  assert.equal(current.recent[0].error, null);
  assert.equal(current.recent[0].progress.created, 1);
  assert.equal(current.recent[0].videoCount, 1);
  assert.deepEqual(
    (await call("GET", "/library?all=1")).body.videos.map((v) => v.bvid),
    ["BV1aa411c7mA"],
  );
  bilibili.readers.video = read;
  await call("POST", url + "/run", {});
  const [finished] = await waitForIdle(call);
  assert.equal(finished.lastStopped, false);
  assert.equal(finished.lastResult.created, 1);
});

async function waitForIdle(call) {
  for (;;) {
    const { body } = await call("GET", "/subscriptions");
    if (body.every((sub) => !sub.running && sub.queuePosition === null))
      return body;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("停用不打断扫描，停用后仍可手动扫描，删除才中止本次读取", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  const link = "BV1aa411c7mA";
  bilibili.upload(link, "春日影 卡拉OK");
  const { body: sub } = await call("POST", "/subscriptions", { link });
  const url = "/subscriptions/" + sub.id;
  const read = bilibili.readers.video;
  const start = async () => {
    const reading = Promise.withResolvers();
    const release = Promise.withResolvers();
    bilibili.readers.video = async (id, signal) => {
      reading.resolve();
      signal.addEventListener("abort", release.resolve, { once: true });
      await release.promise;
      return read(id);
    };
    await call("POST", url + "/run", {});
    await reading.promise;
    return release.resolve;
  };

  const finish = await start();
  const disabled = await call("PATCH", url, { enabled: false });
  assert.equal(disabled.body.enabled, false);
  assert.equal(disabled.body.running, true);
  finish();
  const [finished] = await waitForIdle(call);
  assert.equal(finished.lastResult.created, 1);
  assert.equal(finished.lastStopped, false);

  await start();
  const [manual] = (await call("GET", "/subscriptions")).body;
  assert.equal(manual.enabled, false);
  assert.equal(manual.running, true);
  assert.equal((await call("DELETE", url, {})).status, 200);
  const current = await status();
  assert.equal(current.running.length, 0);
  assert.deepEqual(
    current.recent.map((run) => run.status),
    ["stopped", "done"],
  );
});

test("扫描逐个执行，停止后按未扫优先、上次扫描时间和编号接续", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO subscriptions(id,kind,target,name,last_run_at) VALUES
    ('u_101','uploader','101','甲',now()-interval '2 days'),
    ('u_102','uploader','102','乙',now()-interval '3 days'),
    ('u_103','uploader','103','丙',now()-interval '2 days'),
    ('u_104','uploader','104','丁',now())`);
  await db.query(
    `UPDATE subscriptions SET cursor='{"complete":true}' WHERE id IN ('u_102','u_103')`,
  );
  const started = Promise.withResolvers();
  const requests = [];
  bilibili.readers.source = async ({ input, signal }) => {
    requests.push(input);
    if (input === "104") {
      started.resolve();
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
    }
    return { items: [], finished: true };
  };
  const run = (id) => call("POST", "/subscriptions/u_" + id + "/run", {});
  await run("104");
  await started.promise;
  await run("103");
  const scheduled = runDueSubscription(db, bilibili.readers);
  await call("POST", "/subscriptions", { link: "105", name: "戊" });
  assert.equal((await run("103")).body.queuePosition, 4);
  assert.equal((await run("104")).body.running, true);
  const list = (await call("GET", "/subscriptions")).body;
  const queued = list
    .filter((sub) => sub.queuePosition !== null)
    .sort((a, b) => a.queuePosition - b.queuePosition);
  assert.deepEqual(
    queued.map((sub) => sub.queuePosition),
    [1, 2, 3, 4],
  );
  const expected = ["戊", "乙", "甲", "丙"];
  assert.deepEqual(
    queued.map((sub) => sub.name),
    expected,
  );
  assert.deepEqual((await status()).queuedSubscriptions, [
    { name: "戊", full: true },
    { name: "乙", full: false },
    { name: "甲", full: true },
    { name: "丙", full: false },
  ]);
  assert.deepEqual(requests, ["104"]);
  await call("POST", "/subscriptions/u_104/stop", {});
  await scheduled;
  assert.deepEqual(requests, ["104", "105", "102", "101", "103"]);
  assert.deepEqual((await status()).queuedSubscriptions, []);
});

for (const [every, full] of [
  [5, false],
  [1, true],
]) {
  const mode = full ? "完整扫描" : "日常扫描";
  test(`手动、定时和重启入队都确定为${mode}，排队期间改频率不影响本轮`, async (t) => {
    const { db, call, bilibili, status } = await setup();
    t.after(() => db.end());
    const readers = bilibili.readers;
    const bvid = "BV1aa411c7mA";
    bilibili.upload(bvid, "春日影 卡拉OK");
    await call("POST", "/submissions", { links: [bvid] });
    await call("PATCH", "/maintenance", { fullScanEvery: every });
    await db.query(`INSERT INTO subscriptions(id,kind,target,name,cursor,last_run_at,running_since) VALUES
      ('u_101','uploader','101','队首','{}',NULL,NULL),
      ('u_102','favorite','102','定时','{"complete":true}',now()-interval '2 days',NULL),
      ('u_103','uploader','103','手动','{"complete":true}',now(),NULL),
      ('u_104','uploader','104','重启','{"complete":true}',now(),now())`);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const pages = { 102: [], 103: [], 104: [] };
    const running = [];
    readers.source = async ({ input, page }) => {
      if (input === "101") {
        started.resolve();
        await release.promise;
        return { items: [], finished: true };
      }
      if (input === "103")
        running.push((await status()).running[0]?.progress.full);
      pages[input].push(page);
      return { items: [{ bvid }], finished: page === 2 };
    };
    await closeInterruptedRuns(db);
    await call("POST", "/subscriptions/u_101/run", {});
    // 队首必须先被领取，才有时间在另外三项开始前修改设置。
    await started.promise;
    const scheduled = runDueSubscription(db, readers);
    await call("POST", "/subscriptions/u_103/run", {});
    await call("PATCH", "/maintenance", { fullScanEvery: full ? 5 : 1 });
    const queued = (await call("GET", "/subscriptions")).body.filter(
      (s) => s.queuePosition !== null,
    );
    assert.equal(queued.length, 3);
    for (const sub of queued) assert.equal(sub.queuedFull, full, sub.name);
    release.resolve();
    await scheduled;
    assert.deepEqual(running, full ? [true, true] : [false]);
    const finished = (await status()).recent.find(
      (run) => run.label === "手动",
    );
    assert.equal(finished.progress.full, full);
    for (const read of Object.values(pages))
      assert.deepEqual(read, full ? [1, 2] : [1]);
  });

  test(`${mode}受限后续扫沿用原模式`, async (t) => {
    const { db, call, bilibili } = await setup();
    t.after(() => db.end());
    const bvid = "BV1aa411c7mA";
    bilibili.upload(bvid, "春日影 卡拉OK");
    await call("POST", "/submissions", { links: [bvid] });
    await db.query(`INSERT INTO subscriptions(id,kind,target,cursor) VALUES
      ('u_101','uploader','101','{"complete":true}')`);
    const pages = [];
    bilibili.readers.source = async ({ page }) => {
      pages.push(page);
      if (pages.length === 1)
        throw Object.assign(new Error("暂时受限"), {
          code: "BILIBILI_REQUEST_REJECTED",
        });
      return { items: [{ bvid }], finished: page === 3 };
    };
    await call("PATCH", "/maintenance", { fullScanEvery: every });
    await runDueSubscription(db, bilibili.readers);
    await call("PATCH", "/maintenance", { fullScanEvery: full ? 5 : 1 });
    await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(pages, full ? [1, 1, 2, 3] : [1, 1, 2]);
  });
}

test("完整扫描中途失败，手动和到期重扫都从头读完，成功后重新计数", async (t) => {
  const { db, call, bilibili } = await setup();
  t.after(() => db.end());
  const bvid = "BV1aa411c7mA";
  bilibili.upload(bvid, "春日影 卡拉OK");
  await call("POST", "/submissions", { links: [bvid] });
  await db.query(`INSERT INTO subscriptions(id,kind,target,cursor) VALUES
    ('u_101','favorite','101','{"complete":true,"sinceFull":1}')`);
  const pages = [];
  let failing = true;
  bilibili.readers.source = async ({ page }) => {
    pages.push(page);
    if (page === 2 && failing) throw new Error("返回内容不是有效 JSON");
    return { items: [{ bvid }], finished: page === 3 };
  };
  const scheduled = async () => {
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    await runDueSubscription(db, bilibili.readers);
    return pages.splice(0);
  };
  await call("PATCH", "/maintenance", { fullScanEvery: 1 });
  assert.deepEqual(await scheduled(), [1, 2]);
  await call("PATCH", "/maintenance", { fullScanEvery: 5 });
  assert.equal(
    await runDueSubscription(db, bilibili.readers),
    null,
    "普通错误不立即重试",
  );

  await call("POST", "/subscriptions/u_101/run", {});
  const [retry] = await waitForIdle(call);
  assert.deepEqual(pages.splice(0), [1, 2]);
  assert.equal(retry.lastError, "返回内容不是有效 JSON");

  failing = false;
  assert.deepEqual(await scheduled(), [1, 2, 3]);
  for (let i = 1; i < 5; i++) assert.deepEqual(await scheduled(), [1]);
  assert.deepEqual(await scheduled(), [1, 2, 3]);
});

test("日常扫描失败仍计入周期，按原频率完整扫描", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO subscriptions(id,kind,target,cursor) VALUES
    ('u_101','uploader','101','{"complete":true}')`);
  await call("PATCH", "/maintenance", { fullScanEvery: 3 });
  bilibili.failSource("读取失败");
  for (const full of [false, false, true]) {
    await db.query(
      "UPDATE subscriptions SET last_run_at=now()-interval '2 days'",
    );
    await runDueSubscription(db, bilibili.readers);
    const [run] = (await status()).recent;
    assert.equal(run.status, "failed");
    assert.equal(run.progress.full, full);
  }
});

test("重启后继续排队，停用保留队列位置，取消和删除退出队列", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO subscriptions(id,kind,target,name,queued)
    SELECT 'u_' || id,'uploader',id::text,id::text,true FROM generate_series(101,105) AS id`);
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requests = [];
  bilibili.readers.source = async ({ input }) => {
    requests.push(input);
    if (input === "101") {
      first.resolve();
      await release.promise;
    }
    return { items: [], finished: true };
  };
  await closeInterruptedRuns(db);
  const stop = startBackgroundJobs(db, bilibili.readers);
  t.after(stop);
  await first.promise;
  const result = await call("POST", "/subscriptions/u_102/stop", {});
  assert.equal(result.body.queuePosition, null);
  assert.equal(result.body.lastRunAt, null);
  await call("PATCH", "/subscriptions/u_103", { enabled: false });
  await call("DELETE", "/subscriptions/u_104", {});
  assert.deepEqual(
    (await status()).queuedSubscriptions.map((item) => item.name),
    ["103", "105"],
  );
  release.resolve();
  await waitForIdle(call);
  assert.deepEqual(requests, ["101", "103", "105"]);
  assert.equal((await status()).recent.length, 3);
});

test("失效检查是一条进行中的记录，暂停后接着累计进度，查完后列出状态变了的资源", async () => {
  const { db, call, status, bilibili } = await setup();
  try {
    const all = ["aa", "bb", "cc", "dd", "ee", "ff"].map(
      (x) => "BV1" + x + "411c7m" + x[0].toUpperCase(),
    );
    for (const bvid of all) bilibili.upload(bvid, bvid + " 卡拉OK");
    await call("POST", "/submissions", { links: all.slice(0, 3) });
    await call("POST", "/submissions", { links: all.slice(3) });
    // 六个视频都已到期，最后一个上次检查得稍晚，暂停恢复时才会轮到它。
    await db.query(
      `UPDATE videos SET checked_at=now() -
        CASE WHEN bvid=$1 THEN interval '8 days' ELSE interval '9 days' END`,
      [all[5]],
    );
    assert.equal((await status(null)).catalog.dueForCheck, 6);

    // B 站连续查不清：检查暂停，记录还在进行中
    bilibili.readers.offline = true;
    await runAvailability(db, bilibili.readers, { force: true });
    let current = await status(null);
    const [running] = current.running;
    assert.equal(running?.kind, "availability");
    assert.deepEqual(running.progress, {
      due: 6,
      processed: 5,
      checked: 0,
      changed: 0,
      created: 0,
      reviewing: 0,
      unknown: 5,
    });
    assert.ok(current.availability.pausedUntil);

    // 暂停结束后接着查完；最后一个已经失效
    bilibili.readers.offline = false;
    bilibili.gone.add(all[5]);
    await runAvailability(db, bilibili.readers, {
      now: () => Date.now() + 11 * 60_000,
    });
    current = await status(null);
    assert.deepEqual(current.running, []);
    const finished = current.recent.find((r) => r.kind === "availability");
    assert.equal(finished.status, "done");
    assert.equal(finished.id, running.id, "同一次检查只有一条记录");
    assert.deepEqual(finished.progress, {
      due: 6,
      processed: 6,
      checked: 1,
      changed: 1,
      created: 0,
      reviewing: 0,
      unknown: 5,
    });
    const detail = (await call("GET", "/status/runs/" + finished.id)).body;
    assert.deepEqual(
      detail.videos.map((v) => [v.bvid, v.available]),
      [[all[5], false]],
    );
  } finally {
    await db.end();
  }
});

test("重启后未到期的中断扫描重新排队，停用的订阅跳过", async (t) => {
  const { db, call, status, bilibili } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO subscriptions(id,kind,target,name,enabled,queued,running_since,last_run_at) VALUES
    ('u_101','uploader','101','刚扫过',true,false,now(),now()),
    ('u_102','uploader','102','已停用',false,false,now(),now()),
    ('u_103','uploader','103','未扫过',true,true,NULL,NULL)`);
  // 刚扫过的订阅临时发起了完整扫描，即使当前频率只要求日常扫描，也要完整重跑。
  await db.query(
    `UPDATE subscriptions SET cursor='{"complete":true}',queued_full=true WHERE id='u_101'`,
  );
  await closeInterruptedRuns(db);
  const queued = (await status()).queuedSubscriptions;
  assert.deepEqual(
    queued.map((item) => item.name),
    ["未扫过", "刚扫过"],
  );
  assert.equal(queued[1].full, true);

  const requests = [];
  bilibili.readers.source = async ({ input }) => {
    requests.push(input);
    return { items: [], finished: true };
  };
  const stop = startBackgroundJobs(db, bilibili.readers);
  t.after(stop);
  await waitForIdle(call);
  assert.deepEqual(requests, ["103", "101"]);
});

test("服务重启后中断的订阅可立即从断点续扫，失效检查继续", async () => {
  const { db, call, status, bilibili } = await setup();
  try {
    await db.query(
      `INSERT INTO subscriptions(id,kind,target,name,running_since,last_run_at,cursor)
        VALUES('u_resume','uploader','101','字幕组甲',now(),now(),'{"resume":{"page":3,"after":"cursor2"}}')`,
    );
    await db.query(
      `INSERT INTO task_runs(kind,subject,label)
        VALUES('subscription','u_resume','字幕组甲'),('availability',NULL,'失效检查')`,
    );
    await closeInterruptedRuns(db);
    const current = await status("admin-token");
    assert.deepEqual(
      current.running.map((r) => r.kind),
      ["availability"],
    );
    assert.equal(current.recent[0].status, "failed");
    assert.equal(current.recent[0].error, "服务重启，扫描中断");
    assert.equal(
      "full" in current.recent[0].progress,
      false,
      "旧记录不补写扫描模式",
    );
    const [subscription] = (await call("GET", "/subscriptions")).body;
    assert.equal(subscription.running, false);

    const requests = [];
    bilibili.readers.source = async ({ page, after }) => {
      requests.push([page, after]);
      return { page, items: [], finished: true };
    };
    await runDueSubscription(db, bilibili.readers);
    assert.deepEqual(requests, [[3, "cursor2"]]);
  } finally {
    await db.end();
  }
});
