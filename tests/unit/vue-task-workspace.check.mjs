import assert from "node:assert/strict";
import test from "node:test";
import { indexCatalog } from "../../apps/web/src/domain/catalog/index.ts";
import { searchCatalog } from "../../apps/web/src/domain/catalog/search.ts";
import {
  chooseTaskResource,
  chooseTaskSongs,
  emptyTaskSelection,
  taskTargets,
} from "../../apps/web/src/domain/tasks/selection.ts";
import { createTaskRequestIds } from "../../apps/web/src/services/tasks/request-ids.ts";
import { createTaskPoller } from "../../apps/web/src/services/tasks/task-poller.ts";

const catalog = indexCatalog({
  tags: [],
  tracks: [
    { id: "song", title: "星图", tagIds: [], aliases: [] },
    { id: "another", title: "月面", tagIds: [], aliases: [] },
    { id: "new", title: "无原唱的歌曲", tagIds: [], aliases: [] },
  ],
  versions: [
    { id: "original", trackId: "song", displayName: "原唱", tagIds: [] },
    { id: "cover", trackId: "song", displayName: "翻唱", tagIds: [] },
    { id: "second", trackId: "another", displayName: "其他原唱", tagIds: [] },
  ],
  videos: [
    { id: "on", songVersionId: "original", title: "人声", tagIds: [], url: "" },
    { id: "off", songVersionId: "cover", title: "伴奏", tagIds: [], url: "" },
    {
      id: "second-off",
      songVersionId: "second",
      title: "其他伴奏",
      tagIds: [],
      url: "",
    },
  ],
});

test("整首选择覆盖全资源，取消其中一个资源仍保留其他资源与另一页的勾选", () => {
  const firstPage = chooseTaskSongs(emptyTaskSelection(), ["song"]);
  const twoPages = chooseTaskResource(catalog, firstPage, "second-off", true);
  assert.deepEqual(taskTargets(catalog, twoPages), {
    songs: new Set(["song", "another"]),
    resources: new Set(["on", "off", "second-off"]),
  });
  const withoutVocal = chooseTaskResource(catalog, twoPages, "on", false);
  assert.deepEqual(taskTargets(catalog, withoutVocal), {
    songs: new Set(["song", "another"]),
    resources: new Set(["off", "second-off"]),
  });
  assert.deepEqual(
    taskTargets(
      catalog,
      chooseTaskResource(catalog, withoutVocal, "off", false),
    ),
    {
      songs: new Set(["another"]),
      resources: new Set(["second-off"]),
    },
  );
});

test("任务可按歌名找到尚无原唱的歌曲，公开曲库仍不展示无原唱的记录", () => {
  assert.deepEqual(
    searchCatalog(catalog, "无原唱", [], { includeVersionless: true }).map(
      (result) => result.song.id,
    ),
    ["new"],
  );
  assert.deepEqual(searchCatalog(catalog, "无原唱", []), []);
});

test("提交结果不明时重用同一意图的请求 ID，已受理后再次提交才生成新 ID", () => {
  const ids = createTaskRequestIds(() => crypto.randomUUID());
  const original = { trackId: "song", urls: ["video?p=2"] },
    changed = { trackId: "song", urls: ["video?p=1"] };
  const first = ids.requestId("manual", original);
  assert.notEqual(ids.requestId("manual", changed), first);
  assert.equal(ids.requestId("manual", { ...original }), first);
  ids.acknowledge("manual", first);
  assert.notEqual(ids.requestId("manual", original), first);
});

test("隐藏任务分区不发进度请求，恢复可见后串行刷新且不显示隐藏前的旧结果", async () => {
  const first = Promise.withResolvers(),
    entered = Promise.withResolvers(),
    visible = Promise.withResolvers();
  let inFlight = false,
    started = false,
    overlapped = false;
  const displayed = [];
  const poller = createTaskPoller({
    async read() {
      if (inFlight) overlapped = true;
      if (!started) {
        inFlight = started = true;
        entered.resolve();
        try {
          return await first.promise;
        } finally {
          inFlight = false;
        }
      }
      return "恢复可见后的进度";
    },
    display(result) {
      displayed.push(result);
      visible.resolve();
    },
    live: () => true,
  });
  try {
    await poller.refresh();
    assert.equal(inFlight, false);
    poller.setVisible(true);
    await entered.promise;
    poller.setVisible(false);
    await poller.refresh();
    poller.setVisible(true);
    const resumed = poller.refresh();
    assert.deepEqual(displayed, []);
    first.resolve("隐藏前的进度");
    await Promise.all([resumed, visible.promise]);
    assert.equal(overlapped, false);
    assert.deepEqual(displayed, ["恢复可见后的进度"]);
  } finally {
    poller.stop();
  }
});
