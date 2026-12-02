import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateCatalog } from "#atlas-server/dist/modules/metadata/catalog.js";
import { previewLibrary } from "#atlas-server/dist/modules/metadata/reconcile/preview-library.js";
import { validateLibrary } from "#atlas-server/dist/modules/library/model.js";
const read = (name) =>
  readFile(`outputs/idolmaster-originals/${name}`, "utf8").then(JSON.parse);
const [
  report,
  imported,
  catalog,
  listing,
  evaluations,
  pending,
  excluded,
  preview,
] = await Promise.all(
  [
    "report.json",
    "import.json",
    "catalog.json",
    "raw/list-music.json",
    "candidates.json",
    "pending-review.json",
    "excluded.json",
    "library-preview.json",
  ].map(read),
);
test("real directory is fully partitioned, with no title-based merging", () => {
  assert.equal(
    imported.songs.length + pending.length + excluded.length,
    listing.data.length,
  );
  const ids = [
    ...imported.songs.map((x) => x.sourceSongId),
    ...pending.map((x) => x.songId),
    ...excluded.map((x) => x.songId),
  ];
  assert.equal(new Set(ids).size, listing.data.length);
  assert.equal(report.directorySongs, listing.data.length);
  assert.equal(report.selected, imported.songs.length);
  for (const s of imported.songs) {
    const row = listing.data.find((r) => String(r.song_id) === s.sourceSongId);
    assert.equal(s.title, row.name);
    assert.notEqual(row.music_type, "cover");
  }
  assert.ok(
    excluded.every(
      (x) =>
        listing.data.find((r) => String(r.song_id) === x.songId).music_type ===
        "cover",
    ),
  );
});
test("every real selection has actual members, proven coverage and the largest candidate roster", () => {
  for (const s of imported.songs) {
    const e = evaluations.find((x) => x.songId === s.sourceSongId);
    assert.ok(e.selected);
    assert.equal(e.pending, undefined);
    assert.equal(s.actualMemberCount, s.actualMembers.length);
    assert.ok(s.actualMemberCount > 0);
    assert.equal(
      new Set(s.actualMembers.map((p) => p.sourceMemberId)).size,
      s.actualMemberCount,
    );
    assert.equal(s.selectedVersion.sourceVersionId, null);
    assert.match(s.selectedVersion.localKey, /^local:disc:\d+:row:\d+/);
    assert.equal(e.issues.length, 0);
    assert.equal(e.missingDiscs.length, 0);
    assert.equal(e.unmatchedDiscs.length, 0);
    assert.ok(e.coverage);
    assert.ok(e.candidates.every((c) => c.originalBasis));
    assert.equal(
      s.actualMemberCount,
      Math.max(...e.candidates.map((c) => c.members.length)),
    );
    assert.ok(s.selectionBasis.includes("largest_confirmed_original_roster"));
    const competitors = evaluations.find(
      (x) => x.songId === s.sourceSongId,
    ).selected;
    assert.deepEqual(
      s.actualMembers.map((x) => x.name),
      competitors.members.map((x) => x.name),
    );
  }
});
test("real catalog and website preview validate; reimport adds no duplicate entities", () => {
  validateCatalog(catalog);
  validateLibrary(preview.library);
  assert.equal(catalog.tracks.length, imported.songs.length);
  assert.equal(catalog.versions.length, imported.songs.length);
  const again = previewLibrary(catalog, preview.library);
  assert.equal(again.library.tracks.length, preview.library.tracks.length);
  assert.equal(again.library.versions.length, preview.library.versions.length);
  for (const s of imported.songs) {
    const t = preview.library.tracks.find(
      (t) => t.id === `fujiwarahaji:music:${s.sourceSongId}`,
    );
    if (t) assert.match(t.note, /ふじわらはじめ/);
  }
});
