import test from "node:test";
import assert from "node:assert/strict";
import {
  inferVideoTags,
  inferSiblingVocalTags,
  addExclusiveVideoTag,
} from "@atlas/shared/rules/tag-rules";
import { tagNewResources } from "@atlas/shared/rules/new-resource-rules";
test("negative phrases, instrument sources and page precedence", () => {
  assert.deepEqual(inferVideoTags("无原唱伴奏"), ["off"]);
  assert.deepEqual(inferVideoTags("ニコカラ (DAM音源)"), ["off"]);
  assert.deepEqual(inferVideoTags("On Vocal", "WZY音源"), ["off"]);
  assert.deepEqual(inferVideoTags("on/off vocal", "字幕"), []);
  assert.deepEqual(inferVideoTags("纯K投屏"), []);
});
test("new unknown resources get unmarked vocal; all three vocal tags are exclusive", () => {
  const old = [
    { id: "old", url: "https://www.bilibili.com/video/BVOLD/", tagIds: [] },
  ];
  const added = [
    {
      id: "new",
      sourceTitle: "Song",
      url: "https://www.bilibili.com/video/BVUNKNOWN/",
      tagIds: [],
    },
  ];
  tagNewResources(added, old, ["Song"]);
  assert.deepEqual(added[0].tagIds, ["vocal-unmarked"]);
  assert.deepEqual(old[0].tagIds, []);
  for (const id of ["on", "off", "vocal-unmarked"])
    assert.deepEqual(
      addExclusiveVideoTag(["on", "off", "vocal-unmarked", "live"], id),
      ["live", id],
    );
});
test("historical references no longer supply labels", () => {
  assert.deepEqual(
    inferVideoTags(
      "Unknown",
      "",
      "https://www.bilibili.com/video/BV1VaEJ6ZE5o/",
    ),
    [],
  );
  assert.deepEqual(
    inferVideoTags(
      "Unknown",
      "",
      "https://www.bilibili.com/video/BV1VaEJ6ZE5o/?p=2",
    ),
    [],
  );
});
test("unlabelled arbitrary sibling is not necessarily On", () => {
  const videos = [
    { url: "https://www.bilibili.com/video/BVtest/?p=1", tagIds: ["off"] },
    {
      url: "https://www.bilibili.com/video/BVtest/?p=2",
      title: "Song / WZY音源",
      tagIds: [],
    },
  ];
  assert.equal(inferSiblingVocalTags(videos), 0);
});
test("user audio-source rules override backup and mixed parent titles", () => {
  assert.deepEqual(inferVideoTags("Song", "混剪_chorus(with chu²)"), ["off"]);
  assert.deepEqual(inferVideoTags("Song", "保留和声"), ["off"]);
  for (const part of [
    "cd音频/假名注音",
    "live音频/罗马音注音",
    "CD音源",
    "LIVE音源",
  ])
    assert.deepEqual(inferVideoTags("Song cd/live/off vocal", part), ["on"]);
  assert.deepEqual(inferVideoTags("Song cd/live/off vocal", "不明版本"), []);
  assert.deepEqual(inferVideoTags("Song 有明/伴奏/CD音源", "有明现场"), []);
  assert.deepEqual(
    inferVideoTags(
      "Song on vocal",
      "罗马音",
      "https://www.bilibili.com/video/BV1CT29BgEqf/?p=2",
    ),
    ["on"],
  );
  assert.deepEqual(
    inferVideoTags("Chorus", "Chorus", "", "Chorus".split("|")),
    [],
  );
  assert.deepEqual(
    inferVideoTags("Chorus", "Chorus / 混剪_chorus", "", ["Chorus"]),
    ["off"],
  );
});
