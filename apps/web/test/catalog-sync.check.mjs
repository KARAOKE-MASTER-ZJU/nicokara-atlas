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

test("增量同步合并演唱者表：数组整体替换，null 保持不变，缺少 artists 的旧数据不报错", () => {
  const initial = parseCatalog({
    ...base,
    artists: [{ id: "a_1", name: "沙綾", aliases: ["山吹沙綾", "大橋彩香"] }],
  });
  assert.deepEqual(initial.artists, [
    {
      id: "a_1",
      name: "沙綾",
      aliases: ["山吹沙綾", "大橋彩香"],
      updatedAt: "",
    },
  ]);

  const kept = mergeCatalogDelta(initial, {
    mode: "delta",
    epoch: initial.epoch,
    version: "9007199254740993",
    uploadersUpdatedAt: null,
    upsertedSongs: [],
    removedSongIds: [],
    upsertedVideos: [],
    removedVideoIds: [],
    categories: null,
    artists: null,
    uploaders: [],
  });
  assert.deepEqual(kept.artists, initial.artists);

  const replaced = mergeCatalogDelta(kept, {
    mode: "delta",
    epoch: initial.epoch,
    version: "9007199254740994",
    uploadersUpdatedAt: null,
    upsertedSongs: [],
    removedSongIds: [],
    upsertedVideos: [],
    removedVideoIds: [],
    categories: null,
    artists: [{ id: "a_2", name: "唐 可可", aliases: ["Liyuu"] }],
    uploaders: [],
  });
  assert.deepEqual(replaced.artists, [
    { id: "a_2", name: "唐 可可", aliases: ["Liyuu"], updatedAt: "" },
  ]);

  const cleared = mergeCatalogDelta(replaced, {
    mode: "delta",
    epoch: initial.epoch,
    version: "9007199254740995",
    uploadersUpdatedAt: null,
    upsertedSongs: [],
    removedSongIds: [],
    upsertedVideos: [],
    removedVideoIds: [],
    categories: null,
    artists: [],
    uploaders: [],
  });
  assert.deepEqual(cleared.artists, []);

  // 旧快照缺少 artists 时 parseCatalog 补为空数组，不抛错
  const legacy = parseCatalog({
    epoch: "first",
    version: "1",
    uploadersUpdatedAt: null,
    categories: [],
    songs: [],
    videos: [],
    uploaders: [],
  });
  assert.deepEqual(legacy.artists, []);
});

test("本机旧缓存缺少 artists 字段时不报错，并丢弃旧缓存触发全量重读", async () => {
  const storeData = new Map();
  const prevIdb = globalThis.indexedDB;
  const makeReq = (run) => {
    const req = {};
    queueMicrotask(() => {
      req.result = run();
      req.onsuccess?.();
    });
    return req;
  };
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        const db = {
          close() {},
          transaction() {
            const tx = {
              objectStore() {
                return {
                  get(key) {
                    return makeReq(() => storeData.get(key));
                  },
                  put(val, key) {
                    storeData.set(key, val);
                  },
                  delete(key) {
                    storeData.delete(key);
                  },
                  clear() {
                    storeData.clear();
                  },
                };
              },
            };
            queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
            return tx;
          },
        };
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };
  try {
    // 写入一份不含 artists 的旧缓存
    const { artists: _omit, ...legacySnapshot } = base;
    storeData.set("cursor", {
      epoch: base.epoch,
      version: base.version,
      uploadersUpdatedAt: base.uploadersUpdatedAt,
    });
    storeData.set("snapshot", { schemaVersion: 1, snapshot: legacySnapshot });

    assert.equal(await readCachedCatalog(), null);
    assert.equal(storeData.size, 0);

    // 写入带 artists 的新缓存可以正常读回
    const fresh = parseCatalog({
      ...base,
      artists: [{ id: "a_1", name: "沙綾", aliases: ["大橋彩香"] }],
    });
    await cacheCatalog(fresh);
    const loaded = await readCachedCatalog();
    assert.deepEqual(loaded?.artists, fresh.artists);
  } finally {
    if (prevIdb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = prevIdb;
  }
});
