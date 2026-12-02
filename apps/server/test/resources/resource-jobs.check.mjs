import test from "node:test";
import assert from "node:assert/strict";
import { appendSearchResources } from "../../dist/modules/resources/search/attribution.js";
test("same-name songs are not automatically shared; credited singer selects one song", () => {
  const library = {
    tags: [],
    tracks: [
      { id: "a", title: "FIRE BIRD", aliases: [], tagIds: [] },
      { id: "b", title: "Fire Bird", aliases: [], tagIds: [] },
    ],
    versions: [
      { id: "va", trackId: "a", displayName: "Roselia", tagIds: [] },
      { id: "vb", trackId: "b", displayName: "朝香果林", tagIds: [] },
    ],
    videos: [],
  };
  assert.equal(
    appendSearchResources(library, "a", [
      { title: "【ニコカラ】FIRE BIRD", bvid: "BV1cVmKYLEn3" },
    ]).added,
    0,
  );
  const items = [
    {
      title: "【ニコカラ】FIRE BIRD - Roselia",
      bvid: "BV1cVmKYLEn3",
      parts: [
        { page: 1, part: "On Vocal", duration: "3:00" },
        { page: 2, part: "Off Vocal", duration: "3:00" },
      ],
    },
  ];
  const first = appendSearchResources(library, "a", items);
  const second = appendSearchResources(first.data, "b", items);
  assert.equal(first.added, 2);
  assert.equal(second.added, 0);
  assert.deepEqual(
    second.data.videos.map((v) => v.songVersionId),
    ["va", "va"],
  );
  assert.equal(appendSearchResources(second.data, "a", items).added, 0);
  assert.equal(appendSearchResources(second.data, "b", items).added, 0);
});
test("background import preserves manual data, splits vocals, saves UID and deduplicates retries", () => {
  const library = {
    tags: [],
    tracks: [
      { id: "t", title: "Song", aliases: [], note: "manual", tagIds: [] },
    ],
    versions: [
      {
        id: "v",
        trackId: "t",
        displayName: "Band",
        note: "manual",
        tagIds: [],
      },
    ],
    videos: [],
  };
  const original = JSON.stringify(library);
  const items = [
    {
      title: "【ニコカラ】「Song」",
      bvid: "BVTEST",
      author: "Uploader",
      uploaderId: "1234",
      parts: [
        { page: 1, part: "On Vocal", duration: "3:00" },
        { page: 2, part: "Off Vocal", duration: "3:00" },
      ],
    },
  ];
  const first = appendSearchResources(library, "t", items);
  assert.equal(first.added, 2);
  assert.equal(JSON.stringify(library), original);
  assert.equal(first.data.tracks[0].note, "manual");
  assert.equal(first.data.versions[0].note, "manual");
  assert.ok(first.data.videos[0].tagIds.includes("on"));
  assert.ok(first.data.videos[1].tagIds.includes("off"));
  assert.equal(first.data.videos[0].uploaderId, "1234");
  assert.equal(appendSearchResources(first.data, "t", items).added, 0);
  assert.throws(
    () => appendSearchResources(library, "deleted", items),
    /已删除/,
  );
});
test("unknown background resources have a defined unmarked Vocal tag", () => {
  const library = {
    tags: [],
    tracks: [{ id: "t", title: "Song", aliases: [], tagIds: [] }],
    versions: [{ id: "v", trackId: "t", displayName: "Band", tagIds: [] }],
    videos: [],
  };
  const result = appendSearchResources(library, "t", [
    {
      title: "【ニコカラ】Song",
      bvid: "BVUNKNOWN",
      parts: [{ page: 1, part: "", duration: "3:00" }],
    },
  ]);
  assert.equal(result.added, 1);
  assert.ok(result.data.videos[0].tagIds.includes("vocal-unmarked"));
  assert.equal(
    result.data.tags.find((t) => t.id === "vocal-unmarked").name,
    "未标注Vocal",
  );
});
