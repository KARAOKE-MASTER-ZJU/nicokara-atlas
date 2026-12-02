import test from "node:test";
import assert from "node:assert/strict";
import { enforcePerformerTags } from "../../dist/domains/library/tags.js";
test("indexed repair preserves existing credits, merged tags and tracks containing an uncredited version", () => {
  const data = {
    tags: [
      { id: "performer-unadded", name: "未添加", category: "performer" },
      { id: "performer-a", name: "Singer", category: "performer" },
      { id: "performer-old", name: "Old", mergedInto: "performer-a" },
      { id: "plain", name: "Ｓｉｎｇｅｒ", category: "performer" },
    ],
    tracks: [
      { id: "a", tagIds: ["performer-unadded"] },
      { id: "b", tagIds: ["performer-unadded"] },
    ],
    versions: [
      { id: "a1", trackId: "a", displayName: "Singer", tagIds: [] },
      {
        id: "a2",
        trackId: "a",
        displayName: "未知",
        tagIds: ["performer-unadded"],
      },
      { id: "b1", trackId: "b", displayName: "", tagIds: ["performer-old"] },
    ],
  };
  enforcePerformerTags(data);
  assert.deepEqual(data.versions[0].tagIds, ["performer-a"]);
  assert.deepEqual(data.tracks[0].tagIds, ["performer-unadded"]);
  assert.deepEqual(data.tracks[1].tagIds, []);
  assert.equal(data.tags.length, 4);
  const before = structuredClone(data);
  enforcePerformerTags(data);
  assert.deepEqual(data, before);
});
test("large catalogue tag reads grow linearly rather than once per song/version", () => {
  let reads = 0;
  const count = 8000;
  const data = {
    tags: Array.from({ length: count }, (_, i) => ({
      get id() {
        reads++;
        return "performer-" + i;
      },
      name: "Singer " + i,
      category: "performer",
    })),
    tracks: Array.from({ length: count }, (_, i) => ({
      id: "t" + i,
      tagIds: [],
    })),
    versions: Array.from({ length: count }, (_, i) => ({
      id: "v" + i,
      trackId: "t" + i,
      displayName: "Singer " + i,
      tagIds: ["performer-" + i],
    })),
  };
  enforcePerformerTags(data);
  assert.ok(reads < count * 15, `Excessive tag scans: ${reads}`);
  assert.equal(data.tags.length, count);
  assert.deepEqual(data.versions.at(-1).tagIds, ["performer-" + (count - 1)]);
});
test("repairs display-only singer records and removes stale unadded references without changing existing credits", () => {
  const d = {
    tags: [
      { id: "performer-unadded", name: "未添加", category: "performer" },
      { id: "performer-known", name: "Existing", category: "performer" },
    ],
    tracks: [{ id: "t", tagIds: ["performer-unadded"] }],
    versions: [
      {
        id: "v",
        trackId: "t",
        displayName: " Singer 、Band & Friends ",
        tagIds: ["performer-unadded", "custom"],
      },
      {
        id: "w",
        trackId: "other",
        displayName: "Different credit",
        tagIds: ["performer-known"],
      },
    ],
  };
  enforcePerformerTags(d);
  assert.equal(d.versions[0].tagIds.length, 3);
  assert.ok(!d.versions[0].tagIds.includes("performer-unadded"));
  assert.deepEqual(d.tracks[0].tagIds, []);
  assert.deepEqual(d.versions[1].tagIds, ["performer-known"]);
  const n = d.tags.length;
  enforcePerformerTags(d);
  assert.equal(d.tags.length, n);
});
