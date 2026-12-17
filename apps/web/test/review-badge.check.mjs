import test from "node:test";
import assert from "node:assert/strict";
import { createReviewBadge } from "../src/features/review/review-badge.ts";

const video = (id, status) => ({ id, status });
const snapshot = (...videos) => ({
  version: "1",
  categories: [],
  songs: [],
  videos,
  uploaders: [],
});
const report = (videoId) => ({ videoId });

test("审核角标启动从状态接口读取；请求失败保留已有数字，不清零", async () => {
  let reviewTotal = 3;
  let failure = null;
  const badge = createReviewBadge(async () => {
    if (failure) throw failure;
    return { catalog: { reviewTotal } };
  });
  await badge.refresh();
  assert.equal(badge.count.value, 3);

  reviewTotal = 7;
  await badge.refresh();
  assert.equal(badge.count.value, 7);

  failure = new Error("网络失败");
  await badge.refresh();
  assert.equal(badge.count.value, 7);

  failure = null;
  reviewTotal = 2;
  await badge.refresh();
  assert.equal(badge.count.value, 2);
});

test("审核队列加载与审核、排除、处理报错后同步角标，重叠只算一次", () => {
  const badge = createReviewBadge(async () => ({
    catalog: { reviewTotal: 0 },
  }));
  const p = video("p", "pending");
  const u = video("u", "unreviewed");
  const r = video("r", "reviewed");
  const reports = [report("r")];

  badge.sync(snapshot(p, u, r), reports);
  assert.equal(badge.count.value, 3);

  // 被报错的未审核资源只算一次
  badge.sync(snapshot(p, video("u", "unreviewed"), r), [
    ...reports,
    report("u"),
  ]);
  assert.equal(badge.count.value, 3);

  // 通过待审核资源
  badge.sync(snapshot(p, video("u", "reviewed"), r), reports);
  assert.equal(badge.count.value, 2);

  // 排除待入库资源
  badge.sync(
    snapshot(video("p", "rejected"), video("u", "reviewed"), r),
    reports,
  );
  assert.equal(badge.count.value, 1);

  // 处理报错后，已审核资源不再计入
  badge.sync(snapshot(video("p", "rejected"), video("u", "reviewed"), r), []);
  assert.equal(badge.count.value, 0);
});

test("旧的状态刷新结果不会覆盖更新的审核队列计数；重置后旧请求也不再生效", async () => {
  const pending = [];
  const badge = createReviewBadge(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const stale = badge.refresh();
  badge.sync(snapshot(video("u", "unreviewed")), []);
  assert.equal(badge.count.value, 1);
  pending.shift()({ catalog: { reviewTotal: 9 } });
  await stale;
  assert.equal(badge.count.value, 1);

  const afterReset = badge.refresh();
  badge.reset();
  assert.equal(badge.count.value, 0);
  pending.shift()({ catalog: { reviewTotal: 4 } });
  await afterReset;
  assert.equal(badge.count.value, 0);
});

test("状态页同步最新角标数字，并作废旧的状态刷新请求", async () => {
  const pending = [];
  const badge = createReviewBadge(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const stale = badge.refresh();
  badge.set(6);
  assert.equal(badge.count.value, 6);
  pending.shift()({ catalog: { reviewTotal: 9 } });
  await stale;
  assert.equal(badge.count.value, 6);
});
