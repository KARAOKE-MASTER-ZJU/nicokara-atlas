import assert from "node:assert/strict";
import test from "node:test";
import {
  create,
  parse,
  validateLibrary,
} from "@atlas/shared/rules/backup-data";
import {
  draftFrom,
  favoritesForOwner,
} from "../../apps/web/src/domain/library/document.ts";
import {
  deletionFor,
  deleteCatalogItems,
  renameSong,
} from "../../apps/web/src/domain/library/edit-songs.ts";
import { moveResource } from "../../apps/web/src/domain/library/move-resource.ts";
import { baselineForLocalSave } from "../../apps/web/src/domain/library/local-baseline.ts";

function library() {
  return {
    tags: [
      {
        id: "performer-choir",
        name: "旧合唱团",
        scope: "songVersion",
        category: "performer",
      },
    ],
    tracks: [
      { id: "source-song", title: "源曲", aliases: [], tagIds: [] },
      { id: "destination-song", title: "目标曲", aliases: [], tagIds: [] },
    ],
    versions: [
      {
        id: "source-credit",
        trackId: "source-song",
        displayName: "旧合唱团",
        tagIds: ["performer-choir"],
      },
      {
        id: "destination-credit",
        trackId: "destination-song",
        displayName: "旧合唱团",
        tagIds: ["performer-choir"],
      },
    ],
    videos: [
      {
        id: "part-one",
        songVersionId: "source-credit",
        title: "原声",
        url: "https://www.bilibili.com/video/BV1111111111/?p=1",
        tagIds: [],
        note: "保留备注",
      },
      {
        id: "part-two",
        songVersionId: "destination-credit",
        title: "伴奏",
        url: "https://www.bilibili.com/video/BV1111111111/?p=2",
        tagIds: [],
      },
    ],
  };
}

test("移动资源保留收藏所指的 ID、链接、标签和备注，允许同源的不同分 P，不覆盖相同分 P", () => {
  const fixture = library();
  fixture.videos.push({
    ...fixture.videos[0],
    id: "same-part",
    songVersionId: "destination-credit",
    url: fixture.videos[0].url + "&share_source=copy_web",
  });
  assert.throws(
    () =>
      moveResource(
        fixture,
        "part-one",
        "destination-song",
        "destination-credit",
        () => "unused",
      ),
    /已包含同一资源/,
  );
  assert.equal(
    fixture.videos.find((item) => item.id === "part-one").songVersionId,
    "source-credit",
  );
  fixture.videos.pop();
  const moving = structuredClone(fixture.videos[0]);
  moveResource(
    fixture,
    moving.id,
    "destination-song",
    "destination-credit",
    () => "unused",
  );
  assert.deepEqual(
    fixture.videos.find((item) => item.id === moving.id),
    { ...moving, songVersionId: "destination-credit" },
  );
  assert.equal(
    fixture.videos.find((item) => item.id === "part-two").songVersionId,
    "destination-credit",
  );
});

test("移动非 B 站资源时，相同路径下的不同视频参数或不同站点不视为重复", () => {
  for (const url of [
    "https://example.test/watch?v=2",
    "https://another.test/watch?v=1",
  ]) {
    const fixture = library();
    fixture.videos[0].url = "https://example.test/watch?v=1";
    fixture.videos[1].url = url;
    moveResource(
      fixture,
      "part-one",
      "destination-song",
      "destination-credit",
      () => "unused",
    );
    assert.equal(
      fixture.videos.find((item) => item.id === "part-one").songVersionId,
      "destination-credit",
    );
  }
});

test("行内修改歌手默认只修改当前歌曲，显式联动才更新共享原唱", () => {
  for (const syncRelated of [false, true]) {
    const fixture = library();
    renameSong(
      fixture,
      "source-song",
      {
        title: "新曲名",
        performers: [{ id: "performer-choir", name: "新合唱团" }],
        originals: [],
        syncRelated,
      },
      () => "local",
    );
    const names = fixture.versions.map(
      (version) =>
        fixture.tags.find((tag) => tag.id === version.tagIds[0]).name,
    );
    assert.deepEqual(names, [
      "新合唱团",
      syncRelated ? "新合唱团" : "旧合唱团",
    ]);
    assert.deepEqual(
      fixture.versions.map((version) => version.displayName),
      names,
    );
    assert.deepEqual(
      fixture.tracks.map((song) => song.title),
      ["新曲名", "目标曲"],
    );
  }
});

test("删除整首歌时其原唱、资源和指向它们的收藏都可一并清除，另一首歌保持完整", () => {
  const fixture = library();
  const savedFavorites = [
    "source-song",
    "source-credit",
    "part-one",
    "destination-song",
    "part-two",
  ];
  const removed = deleteCatalogItems(
    fixture,
    deletionFor(fixture, [{ kind: "track", id: "source-song" }]),
  );
  const data = validateLibrary(fixture);
  assert.deepEqual(
    data.tracks.map((item) => item.id),
    ["destination-song"],
  );
  assert.deepEqual(
    data.versions.map((item) => item.id),
    ["destination-credit"],
  );
  assert.deepEqual(
    data.videos.map((item) => item.id),
    ["part-two"],
  );
  assert.deepEqual(
    savedFavorites.filter((id) => !removed.has(id)),
    ["destination-song", "part-two"],
  );
});

test("完整备份保留尚未载入的收藏，同一账号可恢复，其他账号保留自己的收藏", () => {
  const backup = parse(
    JSON.parse(
      JSON.stringify(
        create(
          library(),
          ["part-one", "stale-cloud-id"],
          { pageSize: 20 },
          "原账号",
        ),
      ),
    ),
  );
  const current = ["destination-song"];
  assert.deepEqual(
    favoritesForOwner(
      current,
      "原账号",
      backup.favorites,
      backup.favoritesOwner,
    ),
    ["part-one", "stale-cloud-id"],
  );
  assert.deepEqual(
    favoritesForOwner(
      current,
      "另一账号",
      backup.favorites,
      backup.favoritesOwner,
    ),
    current,
  );
});

test("本机第一次编辑以保存前的云端快照为基准，后续保存不改写旧版留下的基准", () => {
  const before = library(),
    edited = draftFrom(before);
  edited.tracks[0].title = "本机修改";
  const version = "2026-11-26T05:00:00.000Z";
  const first = baselineForLocalSave(null, false, version, before);
  assert.deepEqual(JSON.parse(first), { version, data: before });
  assert.equal(baselineForLocalSave(first, true, version, edited), first);
  const compact = JSON.stringify({
    version,
    lastKnown: "旧客户端只保留部分基准",
  });
  assert.equal(baselineForLocalSave(compact, true, version, edited), compact);
});
