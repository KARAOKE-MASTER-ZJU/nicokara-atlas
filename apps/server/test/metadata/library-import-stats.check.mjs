import test from "node:test";
import assert from "node:assert/strict";
import { finalImportUpdates } from "../../dist/domains/metadata/library-import-stats.js";
test("tag ordering and temporary edits do not count, genuine title/tag/version edits do", () => {
  const before = {
    tracks: [
      { id: "a", title: "A", tagIds: ["project", "series"] },
      { id: "b", title: "B", tagIds: [] },
    ],
    versions: [{ id: "v", displayName: "Old", tagIds: ["one", "two"] }],
  };
  const after = structuredClone(before);
  after.tracks[0].tagIds.reverse();
  after.versions[0].tagIds.reverse();
  assert.equal(finalImportUpdates(before, after).updatedTracks, 0);
  assert.equal(finalImportUpdates(before, after).updatedVersions, 0);
  after.tracks[1].title = "New";
  after.tracks[1].tagIds.push("new");
  after.versions[0].displayName = "New singer";
  const result = finalImportUpdates(before, after);
  assert.equal(result.updatedTracks, 1);
  assert.equal(result.updatedVersions, 1);
  assert.deepEqual(result.trackChanges, [
    { id: "b", fields: ["title", "tagIds"] },
  ]);
});
