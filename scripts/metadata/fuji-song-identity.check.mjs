import test from "node:test";
import assert from "node:assert/strict";
import {
  planDirectory,
  duplicateWorks,
} from "#atlas-server/dist/modules/metadata/sources/fuji/directory.js";
const row = (song_id, name, music_type = "as") => ({
  song_id,
  name,
  music_type,
});
test("reviewed same works merge but distinct same-title compositions survive", () => {
  const rows = duplicateWorks.flatMap((r) => [
    row(r.canonical, r.title, r.musicType),
    row(r.duplicate, r.title, r.musicType),
  ]);
  rows.push(row(194, "メッセージ", "cg"), row(5729, "メッセージ", "sc"));
  const result = planDirectory(rows);
  assert.deepEqual(
    result.directory.map((r) => String(r.song_id)),
    ["194", "3484", "3506", "5729"],
  );
  assert.equal(result.merged.length, 2);
  assert.equal(result.nameCollisions.length, 1);
});
test("unknown same names and case variants are preserved even within a series", () => {
  assert.equal(
    planDirectory([row(1, "Destiny"), row(2, "destiny"), row(3, "Destiny")])
      .directory.length,
    3,
  );
});
test("missing or excluded canonical never causes loss of remaining duplicate", () => {
  const r = duplicateWorks[0],
    rows = [row(r.canonical, r.title), row(r.duplicate, r.title)];
  assert.deepEqual(
    planDirectory(rows, [r.canonical]).directory.map((x) => x.song_id),
    [r.duplicate],
  );
  assert.equal(planDirectory(rows.slice(1)).directory.length, 1);
});
test("source identity drift blocks import instead of deleting a changed song", () => {
  assert.throws(
    () =>
      planDirectory([row(3484, "アクセルレーション"), row(7938, "different")]),
    /identity changed/,
  );
  assert.throws(() => planDirectory([row(1, "A"), row(1, "B")]), /Conflicting/);
});
