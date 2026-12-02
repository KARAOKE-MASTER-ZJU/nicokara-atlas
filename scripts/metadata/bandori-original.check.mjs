import test from "node:test";
import assert from "node:assert/strict";
import {
  originalCatalog,
  originalDelta,
  reconcileIds,
} from "#atlas-server/dist/modules/metadata/sources/bandori/originals/catalog.js";
const source = (id, time = "2026-10-07T00:00:00Z") => ({
  id,
  source: "bestdori",
  sourceId: id,
  url: "https://bestdori.com/info/songs/1",
  collectedAt: time,
});
const track = (id, type = "original", extra = {}) => ({
  id,
  title: id,
  aliases: [],
  songType: type,
  source: source(id),
  sources: [source(id)],
  ...extra,
});
const catalog = (tracks) => ({
  tracks,
  versions: tracks.map((t) => ({
    id: `v:${t.id}`,
    trackId: t.id,
    performerIds: ["p"],
    variant: [],
    songType: t.songType,
  })),
  performers: [{ id: "p" }],
  reviews: [],
});
test("only explicit originals are selected; conflicts and unknowns stay excluded", () => {
  const c = originalCatalog(
    catalog([
      track("a"),
      track("b", "cover"),
      track("c", null),
      track("d", "original", { typeConflict: true }),
    ]),
  );
  assert.deepEqual(
    c.tracks.map((t) => t.id),
    ["a"],
  );
  assert.equal(c.versions.length, 1);
});
test("timestamps do not create changes; title changes and removals are visible", () => {
  const before = catalog([track("a"), track("b")]),
    after = catalog([
      track("a", "original", {
        sources: [source("a", "2026-10-08T00:00:00Z")],
      }),
    ]);
  assert.deepEqual(originalDelta(before, after), {
    added: [],
    changed: [],
    noLongerConfirmed: ["b"],
  });
  after.tracks[0].title = "changed";
  assert.deepEqual(originalDelta(before, after).changed, ["a"]);
});
test("later canonical source preserves IDs; ambiguous source merges are blocked", () => {
  const before = catalog([track("old")]),
    after = catalog([
      track("new", "original", { sources: [source("old"), source("new")] }),
    ]);
  const result = reconcileIds(after, before);
  assert.equal(result.tracks[0].id, "old");
  assert.equal(result.versions[0].id, "v:old");
  before.tracks.push(track("new"));
  assert.throws(() => reconcileIds(after, before), /Ambiguous/);
});
