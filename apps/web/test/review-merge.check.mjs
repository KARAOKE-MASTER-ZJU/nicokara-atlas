import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeReviewSnapshot,
  reviewSnapshot,
  reviewBadgeTotal,
  reviewCounts,
  reviewQueue,
  reviewTabs,
} from "../src/domain/review/queue.ts";

const video = (id, status, extra = {}) => ({
  id,
  bvid: "BV" + id,
  page: 1,
  cid: 1,
  songId: null,
  title: id,
  partTitle: "",
  uploaderMid: null,
  durationSec: 200,
  priority: 0,
  status,
  vocal: "unknown",
  available: true,
  source: "manual",
  sourceTags: [],
  keywords: [],
  note: "",
  updatedAt: "t1",
  ...extra,
});
const song = (id, title) => ({
  id,
  title,
  artists: [],
  aliases: [],
  keywords: [],
  groupId: null,
  note: "",
  status: "active",
  categoryIds: [],
  updatedAt: "t1",
});
const snapshot = (version, videos, songs = [], uploaders = []) => ({
  version,
  categories: [],
  songs,
  videos,
  uploaders,
});
const report = (videoId) => ({
  id: "r" + videoId,
  videoId,
  kind: "other",
  note: "",
});
const ids = (rows) => rows.map((row) => row.id);

test("待审核的资源从公开曲库取出，和队列里被报错的同一条只出现一次，各分类与角标和完整队列一致", () => {
  // 改之前队列接口返回的完整数据，按收录先后排列
  const full = [
    video("p1", "pending"),
    video("u1", "unreviewed"),
    video("r1", "reviewed"),
    video("u2", "unreviewed"),
    video("p2", "pending"),
    video("u3", "unreviewed"),
  ];
  const reports = [report("u2"), report("r1")];
  // 现在队列只返回待入库和被报错的；公开曲库有全部非排除、非待入库的资源
  const queue = snapshot(
    "10",
    full.filter((v) => v.status === "pending" || ["u2", "r1"].includes(v.id)),
  );
  const library = snapshot(
    "10",
    full.filter((v) => v.status !== "pending").concat(video("r2", "reviewed")),
  );
  const merged = mergeReviewSnapshot(queue, "10", new Map(), library);
  const before = snapshot("10", full);

  assert.equal(new Set(ids(merged.videos)).size, merged.videos.length, "去重");
  assert.deepEqual(
    reviewCounts(merged, reports),
    reviewCounts(before, reports),
  );
  assert.equal(
    reviewBadgeTotal(merged, reports),
    reviewBadgeTotal(before, reports),
  );
  for (const { id: tab } of reviewTabs) {
    if (tab === "rejected") continue;
    const tabIds = (data) =>
      reviewQueue(data, reports, tab, () => [], false).map((i) => i.video.id);
    assert.deepEqual(tabIds(merged), tabIds(before), tab);
  }
});

test("同一条记录以较新的一边为准：曲库比队列新用曲库，本页保存过且比曲库新的用保存结果", () => {
  const queue = snapshot("10", [
    video("p1", "pending"),
    video("u2", "unreviewed", { updatedAt: "old" }),
  ]);
  // 曲库同步到 12：p1 被别人通过入库，u2 改了人声
  const library = snapshot("12", [
    video("p1", "unreviewed", { updatedAt: "approved" }),
    video("u2", "unreviewed", { updatedAt: "new", vocal: "on" }),
    video("u3", "unreviewed"),
  ]);
  const merged = mergeReviewSnapshot(queue, "10", new Map(), library);
  const byId = new Map(merged.videos.map((v) => [v.id, v]));
  assert.equal(
    byId.get("p1").status,
    "unreviewed",
    "待入库被通过后不再显示旧状态",
  );
  assert.equal(byId.get("u2").updatedAt, "new");
  assert.equal(merged.version, "12");

  // 本页在版本 15 通过了 u3、忽略（删除）了 u2；曲库还停在 12
  const local = snapshot("15", [
    video("p1", "pending"),
    video("u3", "reviewed", { updatedAt: "mine" }),
  ]);
  const written = new Map([
    ["u3", "15"],
    ["u2", "15"],
  ]);
  const stale = mergeReviewSnapshot(local, "10", written, library);
  const staleById = new Map(stale.videos.map((v) => [v.id, v]));
  assert.equal(staleById.get("u3").status, "reviewed");
  assert.equal(staleById.has("u2"), false, "刚忽略的资源不从旧曲库里冒出来");
  assert.equal(
    staleById.get("p1").status,
    "unreviewed",
    "没在本页保存过的照样用更新的曲库",
  );

  // 曲库同步到 16 之后以曲库为准
  const caughtUp = snapshot("16", [
    video("p1", "unreviewed"),
    video("u3", "unreviewed", { updatedAt: "theirs" }),
  ]);
  const later = mergeReviewSnapshot(local, "10", written, caughtUp);
  assert.equal(later.videos.find((v) => v.id === "u3").updatedAt, "theirs");
});

test("歌曲和 UP 主合并两边：队列里的旧歌被曲库更新的版本替换，本页改过的歌保留", () => {
  const queue = snapshot(
    "10",
    [video("p1", "pending", { songId: "s1", uploaderMid: 7 })],
    [song("s1", "旧名"), song("s2", "本页改名")],
    [{ mid: 7, name: "甲", updatedAt: "t" }],
  );
  const library = snapshot(
    "12",
    [video("u1", "unreviewed", { songId: "s3", uploaderMid: 8 })],
    [song("s1", "新名"), song("s2", "别人改名"), song("s3", "曲库里的歌")],
    [{ mid: 8, name: "乙", updatedAt: "t" }],
  );
  const merged = mergeReviewSnapshot(
    queue,
    "10",
    new Map([["s2", "13"]]),
    library,
  );
  const titles = Object.fromEntries(merged.songs.map((s) => [s.id, s.title]));
  assert.deepEqual(titles, { s1: "新名", s2: "本页改名", s3: "曲库里的歌" });
  assert.deepEqual(merged.uploaders.map((u) => u.mid).sort(), [7, 8]);
});

test("队列首次载入之前不并入本地曲库：没有可见条目、计数为零；载入后条目和角标都按完整数据", () => {
  const library = snapshot("10", [
    video("u1", "unreviewed"),
    video("u2", "unreviewed"),
    video("r1", "reviewed"),
  ]);
  const empty = snapshot("0", []);
  const before = reviewSnapshot(false, empty, "0", new Map(), library);
  for (const { id: tab } of reviewTabs)
    assert.deepEqual(reviewQueue(before, [], tab), [], tab);
  assert.deepEqual(reviewCounts(before, []), {
    pending: 0,
    unreviewed: 0,
    reported: 0,
    rejected: 0,
  });

  const queue = snapshot("10", [
    video("p1", "pending"),
    video("u2", "unreviewed"),
  ]);
  const reports = [report("u2")];
  const after = reviewSnapshot(true, queue, "10", new Map(), library);
  const tabIds = (tab) =>
    reviewQueue(after, reports, tab, () => [], false).map((i) => i.video.id);
  assert.deepEqual(tabIds("pending"), ["p1"]);
  assert.deepEqual(tabIds("unreviewed"), ["u1"]);
  assert.deepEqual(tabIds("reported"), ["u2"]);
  assert.equal(reviewBadgeTotal(after, reports), 3);
});
