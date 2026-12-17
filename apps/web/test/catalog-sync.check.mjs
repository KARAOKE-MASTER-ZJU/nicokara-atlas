import assert from "node:assert/strict";
import test from "node:test";
import { parseCatalog } from "../src/domain/catalog/snapshot.ts";
import { mergeCatalogDelta } from "../src/domain/catalog/delta.ts";
import {
  cacheCatalog,
  readCachedCatalog,
} from "../src/services/storage/catalog-cache.ts";

const song = (id, title = id) => ({
  id,
  title,
  artists: [],
  aliases: [],
  categoryIds: [],
  status: "active",
});
const video = (id, page = 1) => ({
  id,
  bvid: "BV1xx411c7mD",
  page,
  status: "reviewed",
});
const base = parseCatalog({
  epoch: "first",
  version: "9007199254740992",
  uploadersUpdatedAt: null,
  categories: [],
  songs: [song("a"), song("b")],
  videos: [video("v1"), video("v2")],
  uploaders: [],
});

test("曲库合并恢复的条目、变更的分 P 和 UP 主时与完整读取顺序一致，原快照不变", () => {
  const delta = {
    mode: "delta",
    epoch: base.epoch,
    version: "9007199254740993",
    uploadersUpdatedAt: "2026-12-01T12:00:00.123456Z",
    upsertedSongs: [song("c"), song("a", "改名")],
    songPositions: [0, 1],
    removedSongIds: ["b"],
    upsertedVideos: [video("v1", 3)],
    removedVideoIds: ["v2"],
    categories: [{ id: "c", name: "分类" }],
    uploaders: [{ mid: 1, name: "甲" }],
  };
  const merged = mergeCatalogDelta(base, delta);
  assert.deepEqual(
    merged,
    parseCatalog({
      ...base,
      version: delta.version,
      uploadersUpdatedAt: delta.uploadersUpdatedAt,
      songs: delta.upsertedSongs,
      videos: delta.upsertedVideos,
      uploaders: delta.uploaders,
      categories: delta.categories,
    }),
  );
  assert.equal(base.videos[0].page, 1);
  assert.equal(base.songs[0].title, "a");
  const renamed = mergeCatalogDelta(merged, {
    ...delta,
    uploadersUpdatedAt: "2026-12-01T12:00:00.123457Z",
    upsertedSongs: [],
    removedSongIds: [],
    songPositions: undefined,
    upsertedVideos: [],
    removedVideoIds: [],
    categories: null,
    uploaders: [{ mid: 1, name: "乙" }],
  });
  assert.equal(renamed.uploaders[0].name, "乙");
  assert.deepEqual(renamed.categories, merged.categories);
  assert.equal(
    mergeCatalogDelta(merged, { mode: "reset", version: "1", epoch: "new" }),
    null,
  );
});

test("增量缺少位置或位置无效时放弃整批，保留当前快照供全量刷新", () => {
  const delta = {
    mode: "delta",
    epoch: base.epoch,
    version: "9007199254740993",
    uploadersUpdatedAt: null,
    upsertedSongs: [song("a", "改名")],
    removedSongIds: [],
    upsertedVideos: [video("v3")],
    removedVideoIds: [],
    categories: null,
    uploaders: [],
  };
  for (const positions of [
    { songPositions: [] },
    { songPositions: [-1] },
    { videoPositions: [3] },
    { videoPositions: [1, 2] },
  ]) {
    assert.equal(mergeCatalogDelta(base, { ...delta, ...positions }), null);
  }
  assert.equal(base.songs[0].title, "a");
  assert.deepEqual(
    base.videos.map((v) => v.id),
    ["v1", "v2"],
  );
});

test("浏览器禁止本地数据库时，缓存读写都能降级", async () => {
  await cacheCatalog(base);
  assert.equal(await readCachedCatalog(), null);
});
