import assert from "node:assert/strict";
import test from "node:test";
import {
  commitFavoriteOrder,
  groupFavoriteItems,
  moveFavoriteSong,
  numberFavoriteSongs,
  projectFavorites,
} from "../../apps/web/src/domain/favorites/order.ts";
import { buildKtvChoices } from "../../apps/web/src/domain/ktv/requests.ts";

function video(id, part, tag, options = {}) {
  return {
    id,
    title: id,
    url: "https://www.bilibili.com/video/BV0000000001/?p=" + part,
    tagIds: [tag],
    ...options,
  };
}
function song(id, resources, versionId = id + "-version") {
  return {
    song: { id, title: id },
    versions: [{ version: { id: versionId }, resources }],
  };
}

test("收藏按已保存的顺序显示，单独收藏的版本或资源不会带入同曲其他资源", () => {
  const a1 = video("a-one", 1, "on"),
    a2 = video("a-two", 2, "off"),
    b1 = video("b-one", 3, "on"),
    c1 = video("c-one", 4, "off");
  const results = [song("a", [a1, a2]), song("b", [b1]), song("c", [c1])];
  const saved = ["b-version", "a-two"];
  const grouped = groupFavoriteItems(
    saved,
    new Map([
      ["b-version", "b"],
      ["a-two", "a"],
    ]),
  );
  assert.deepEqual(
    projectFavorites(results, new Set(saved), [...grouped.keys()]).map(
      (entry) => [
        entry.song.id,
        entry.versions.flatMap((version) =>
          version.resources.map((item) => item.id),
        ),
      ],
    ),
    [
      ["b", ["b-one"]],
      ["a", ["a-two"]],
    ],
  );
});

test("合集排序拒绝重复编号，保存只调整整组顺序并保留暂未载入的收藏项", () => {
  const order = ["first", "second", "third"];
  assert.throws(
    () =>
      numberFavoriteSongs(
        order,
        new Map([
          ["first", "2"],
          ["second", "2"],
        ]),
      ),
    /编号 2 重复/,
  );
  const byNumber = numberFavoriteSongs(order, new Map([["third", "1"]]));
  assert.deepEqual(byNumber, ["third", "first", "second"]);
  const byDrag = moveFavoriteSong(byNumber, "second", "first", false);
  const groups = new Map([
    ["first", ["a", "a-video"]],
    ["second", ["b"]],
    ["third", ["c"]],
  ]);
  assert.deepEqual(
    commitFavoriteOrder(byDrag, groups, [
      "a",
      "a-video",
      "b",
      "c",
      "unresolved",
    ]),
    ["c", "b", "a", "a-video", "unresolved"],
  );
});

test("全合集点歌沿用确认顺序和可用偏好，批量多选沿用手选顺序且不重复提交同一分 P", () => {
  const a = video("a-preferred", 2, "off"),
    fallback = video("a-on", 1, "on"),
    b = video("b-on", 3, "on");
  const samePart = video("a-duplicate", 2, "off", {
    url: a.url + "&share_source=copy_web",
  });
  const bad = video("missing", 4, "on", { available: false });
  const results = [
    song("b", [b]),
    song("a", [fallback, a, samePart]),
    song("c", [bad]),
  ];
  const preferences = new Map([
    ["a", a.id],
    ["c", bad.id],
  ]);
  assert.deepEqual(
    buildKtvChoices(results, ["b", "a", "c"], preferences, 0).map(
      ({ video }) => video.id,
    ),
    ["b-on", "a-preferred"],
  );
  const collection = [
    "a-on",
    "b-version",
    "a-preferred",
    "a-duplicate",
    "missing",
  ];
  assert.deepEqual(
    buildKtvChoices(results, collection, preferences, 0).map(
      ({ video }) => video.id,
    ),
    ["a-on", "b-on", "a-preferred"],
  );
  const picks = [
    { kind: "video", id: "a-duplicate" },
    { kind: "track", id: "b" },
    { kind: "track", id: "a" },
    { kind: "track", id: "c" },
  ];
  assert.deepEqual(
    buildKtvChoices(results, picks, preferences, 0).map(({ video, picks }) => [
      video.id,
      picks,
    ]),
    [
      ["a-duplicate", [picks[0], picks[2]]],
      ["b-on", [picks[1]]],
    ],
  );
});
