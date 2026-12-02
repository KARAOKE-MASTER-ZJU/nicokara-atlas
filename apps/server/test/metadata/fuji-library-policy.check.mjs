import test from "node:test";
import assert from "node:assert/strict";
import { applyFujiLibraryPolicy } from "../../dist/modules/metadata/sources/fuji/library.js";
import { planDirectory } from "../../dist/modules/metadata/sources/fuji/directory.js";
test("explicit Message exclusion preserves CG and all eleven resources", () => {
  const data = {
    tracks: [
      { id: "fujiwarahaji:music:194", title: "メッセージ" },
      { id: "fujiwarahaji:music:5728", title: "メッセージ" },
    ],
    versions: [
      { id: "cg", trackId: "fujiwarahaji:music:194" },
      { id: "sc", trackId: "fujiwarahaji:music:5728" },
    ],
    videos: Array.from({ length: 11 }, (_, i) => ({
      id: "v" + i,
      songVersionId: "cg",
    })),
  };
  const resources = structuredClone(data.videos),
    kept = structuredClone(data.tracks[0]);
  const report = applyFujiLibraryPolicy(data);
  assert.deepEqual(report.removedTracks, ["fujiwarahaji:music:5728"]);
  assert.deepEqual(data.tracks, [kept]);
  assert.deepEqual(data.videos, resources);
  assert.equal(data.versions.length, 1);
  assert.equal(applyFujiLibraryPolicy(data).removedTracks.length, 0);
  assert.deepEqual(
    planDirectory([
      { song_id: 194, name: "メッセージ", music_type: "cg" },
      { song_id: 5728, name: "メッセージ", music_type: "sc" },
    ]).directory.map((row) => row.song_id),
    [194],
  );
});
test("unexpected resources stop automatic exclusion before changing data", () => {
  const data = {
    tracks: [{ id: "fujiwarahaji:music:5728" }],
    versions: [{ id: "sc", trackId: "fujiwarahaji:music:5728" }],
    videos: [{ songVersionId: "sc" }],
  };
  assert.throws(() => applyFujiLibraryPolicy(data), /acquired resources/);
  assert.equal(data.tracks.length, 1);
});
