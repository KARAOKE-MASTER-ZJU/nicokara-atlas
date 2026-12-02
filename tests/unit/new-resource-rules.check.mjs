import test from "node:test";
import assert from "node:assert/strict";
import {
  prepareNewResourceParts,
  tagNewResources,
  isExistingResource,
} from "@atlas/shared/rules/new-resource-rules";

test("letter resource with parenthesized metadata retains both vocal parts", () => {
  const item = {
    bvid: "BV1kNhq6pEgT",
    title:
      "【ニコカラ/ktv字幕】【蓝鸟】 (含分词) 未完成なラブレター  -  恋文乙女純情派 (Lovelive!) 【纯k自用】(On/Off Vocal))",
    parts: [
      { page: 1, part: "on_vocal_live", duration: "4:04" },
      { page: 2, part: "off_vocal_live", duration: "4:04" },
    ],
  };
  assert.equal(prepareNewResourceParts("未完成なラブレター", item).length, 2);
});

test("keyword tags and strict title boundary both required", () => {
  const item = {
    bvid: "BVtest",
    title: "「Floral Haven」",
    tags: ["ニコカラ"],
    parts: [{ page: 1, part: "On vocal" }],
  };
  assert.equal(prepareNewResourceParts("Floral Haven", item).length, 1);
  assert.equal(
    prepareNewResourceParts("R", { ...item, title: "RAIN" }).length,
    0,
  );
  assert.equal(
    prepareNewResourceParts("Floral Haven", { ...item, tags: [] }).length,
    0,
  );
  assert.equal(
    prepareNewResourceParts("R", {
      ...item,
      title: "合集",
      parts: [{ page: 1, part: "「R」 Off vocal" }],
    }).length,
    1,
  );
});

test("new sibling inference and duration screening never mutate old resources", () => {
  const old = [
    {
      id: "old",
      url: "https://www.bilibili.com/video/BVtest/?p=1",
      tagIds: ["off", "live"],
      duration: "0:05",
    },
  ];
  const original = JSON.stringify(old);
  const added = [
    {
      id: "new",
      url: "https://www.bilibili.com/video/BVtest/?p=2",
      sourceTitle: "【ニコカラ】R",
      sourcePartTitle: "字幕",
      duration: "10:01",
    },
  ];
  tagNewResources(added, old);
  assert.deepEqual(added[0].tagIds, ["on", "custom-time-anomaly"]);
  assert.equal(JSON.stringify(old), original);
  assert.ok(isExistingResource("https://www.bilibili.com/video/BVtest/", old));
});
