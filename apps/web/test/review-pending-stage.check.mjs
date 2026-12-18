// 待入库「转待审核」行为检查：绑定 B 站的普通账号可见并可用，转入后资源出现在待审核栏、计数与角标同步。
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../server/dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../tests/helpers/database.mjs";
import { parseCatalog, withUrl } from "../src/domain/catalog/snapshot.ts";
import {
  mergeReviewSnapshot,
  reviewCounts,
  reviewQueue,
  reviewTabActions,
} from "../src/domain/review/queue.ts";
import { createReviewBadge } from "../src/features/review/review-badge.ts";

async function setup() {
  const db = await openTestDatabase();
  const member = randomUUID();
  await db.query("INSERT INTO profiles(id,username) VALUES($1,'member')", [
    member,
  ]);
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("member-token"), member],
  );
  await bindTestAccount(db, "member");
  const api = createTestApp(db);
  const call = async (method, url, body) => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        Cookie: "__Host-atlas_session=member-token",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  return { db, call };
}

test("各审核栏权限：普通账号在待入库栏可见通过与转待审核，不可见排除与忽略", () => {
  assert.deepEqual(reviewTabActions("pending", false), {
    approve: true,
    stage: true,
    reject: false,
    ignore: false,
    resolve: false,
    restore: false,
  });
  assert.deepEqual(reviewTabActions("pending", true), {
    approve: true,
    stage: true,
    reject: true,
    ignore: true,
    resolve: false,
    restore: false,
  });
  assert.deepEqual(reviewTabActions("unreviewed", false), {
    approve: true,
    stage: false,
    reject: false,
    ignore: false,
    resolve: false,
    restore: false,
  });
  assert.deepEqual(reviewTabActions("unreviewed", true), {
    approve: true,
    stage: false,
    reject: true,
    ignore: true,
    resolve: false,
    restore: false,
  });
  assert.equal(reviewTabActions("reported", true).stage, false);
  assert.equal(reviewTabActions("rejected", true).stage, false);
});

test("普通账号将待入库资源转待审核后，立即移入待审核栏且计数与审核角标正确", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  await db.query(`INSERT INTO videos(id,bvid,cid,title,status,source)
    VALUES('v_p1','BV1pp411c7m1',1,'待入库一','pending','manual'),
          ('v_p2','BV1pp411c7m2',1,'待入库二','pending','manual'),
          ('v_u1','BV1uu411c7m1',1,'已待审核','unreviewed','manual')`);

  const queueRes = await call("GET", "/review/queue");
  assert.equal(queueRes.status, 200);
  const libRes = await call("GET", "/library");
  assert.equal(libRes.status, 200);
  const statusBefore = await call("GET", "/status");
  assert.equal(statusBefore.status, 200);

  const parseQueue = (body) => parseCatalog({ ...body, categories: [] });
  const queue = parseQueue(queueRes.body);
  const library = parseCatalog(libRes.body);
  const reports = queueRes.body.reports;
  const badge = createReviewBadge(
    async () => (await call("GET", "/status")).body,
  );

  const initial = mergeReviewSnapshot(queue, queue.version, new Map(), library);
  badge.sync(initial, reports);
  assert.deepEqual(reviewCounts(initial, reports), {
    pending: 2,
    unreviewed: 1,
    reported: 0,
    rejected: 0,
  });
  assert.equal(badge.count.value, 3);
  assert.equal(statusBefore.body.catalog.reviewTotal, 3);

  // 普通账号将 v_p1 从待入库转为待审核
  const target = initial.videos.find((video) => video.id === "v_p1");
  const savedRes = await call("POST", "/changes", {
    changes: [
      {
        type: "video.update",
        id: target.id,
        expected: target.updatedAt,
        data: { status: "unreviewed" },
      },
    ],
  });
  assert.equal(savedRes.status, 200, JSON.stringify(savedRes.body));

  // 公开曲库尚未同步到新版本前，用保存回执合并后的结果应立即生效
  const written = new Map([[target.id, savedRes.body.version]]);
  const updatedQueue = {
    ...queue,
    version: savedRes.body.version,
    videos: queue.videos.map((video) =>
      video.id === target.id ? withUrl(savedRes.body.records[0]) : video,
    ),
  };
  const immediate = mergeReviewSnapshot(
    updatedQueue,
    queue.version,
    written,
    library,
  );
  badge.sync(immediate, reports);
  assert.deepEqual(
    reviewQueue(immediate, reports, "pending").map((item) => item.video.id),
    ["v_p2"],
  );
  assert.deepEqual(
    reviewQueue(immediate, reports, "unreviewed")
      .map((item) => item.video.id)
      .sort(),
    ["v_p1", "v_u1"],
  );
  assert.deepEqual(reviewCounts(immediate, reports), {
    pending: 1,
    unreviewed: 2,
    reported: 0,
    rejected: 0,
  });
  assert.equal(badge.count.value, 3);

  const statusAfter = await call("GET", "/status");
  assert.equal(statusAfter.body.catalog.reviewTotal, 3);

  // 公开曲库与队列重新同步后结果一致
  const freshQueue = parseQueue((await call("GET", "/review/queue")).body);
  const freshLibrary = parseCatalog((await call("GET", "/library")).body);
  const synced = mergeReviewSnapshot(
    freshQueue,
    freshQueue.version,
    new Map(),
    freshLibrary,
  );
  badge.sync(synced, []);
  assert.deepEqual(
    reviewQueue(synced, [], "pending").map((item) => item.video.id),
    ["v_p2"],
  );
  assert.deepEqual(
    reviewQueue(synced, [], "unreviewed")
      .map((item) => item.video.id)
      .sort(),
    ["v_p1", "v_u1"],
  );
  assert.equal(badge.count.value, 3);

  // 在待审核栏通过 v_p1 后，待审核计数与审核角标同步减一
  const moved = synced.videos.find((video) => video.id === "v_p1");
  const approveRes = await call("POST", "/changes", {
    changes: [
      {
        type: "video.update",
        id: moved.id,
        expected: moved.updatedAt,
        data: { status: "reviewed" },
      },
    ],
  });
  assert.equal(approveRes.status, 200);
  const finalLibrary = parseCatalog((await call("GET", "/library")).body);
  const finalQueue = parseQueue((await call("GET", "/review/queue")).body);
  const finalMerged = mergeReviewSnapshot(
    finalQueue,
    finalQueue.version,
    new Map(),
    finalLibrary,
  );
  badge.sync(finalMerged, []);
  assert.deepEqual(reviewCounts(finalMerged, []), {
    pending: 1,
    unreviewed: 1,
    reported: 0,
    rejected: 0,
  });
  assert.equal(badge.count.value, 2);
  assert.equal((await call("GET", "/status")).body.catalog.reviewTotal, 2);
});
