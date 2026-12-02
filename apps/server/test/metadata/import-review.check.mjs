import test from "node:test";
import assert from "node:assert/strict";
import {
  append as appendImportedTrack,
  sourceTrack as findSourceTrack,
  resolve as resolveImportReview,
} from "@atlas/shared/rules/import-review";
import { appendBandoriCovers } from "../../dist/modules/metadata/sources/bandori/covers/library.js";
import { validateLibrary } from "../../dist/modules/library/model.js";
const data = () => ({
  tags: [],
  tracks: [
    { id: "old", title: "ALIVE", aliases: [], note: "manual", tagIds: [] },
  ],
  versions: [
    {
      id: "old-v",
      trackId: "old",
      displayName: "Old Singer",
      note: "",
      tagIds: [],
    },
  ],
  videos: [],
});
const incoming = () => ({
  id: "new",
  title: "ＡＬＩＶＥ",
  aliases: [],
  note: "source",
  tagIds: [],
});
test("normalized same title queues review without changing original", () => {
  const d = data(),
    old = JSON.stringify(d.tracks[0]),
    t = appendImportedTrack(d, incoming());
  assert.equal(t.importReview.status, "pending");
  assert.equal(d.tracks.length, 2);
  assert.equal(JSON.stringify(d.tracks[0]), old);
  assert.equal(appendImportedTrack(d, incoming()), t);
  assert.equal(d.tracks.length, 2);
});
test("manual merge preserves versions/resources, notes and stable source association", () => {
  const d = data();
  appendImportedTrack(d, incoming());
  d.versions.push({
    id: "new-v",
    trackId: "new",
    displayName: "New Singer",
    note: "evidence",
    tagIds: [],
  });
  d.videos.push({
    id: "video",
    songVersionId: "new-v",
    title: "video",
    url: "https://example.com/video",
    tagIds: [],
  });
  const target = resolveImportReview(d, "new", "old");
  assert.equal(d.tracks.length, 1);
  assert.equal(target.note, "manual");
  assert.equal(target.mergedTrackRecords[0].note, "source");
  assert.equal(d.versions[1].trackId, "old");
  assert.equal(d.videos[0].songVersionId, "new-v");
  assert.equal(findSourceTrack(d, "new").id, "old");
  assert.equal(appendImportedTrack(d, incoming()).id, "old");
  validateLibrary(d);
  assert.throws(() => resolveImportReview(d, "new", "old"));
});
test("independent choice stays decided on repeated imports", () => {
  const d = data();
  appendImportedTrack(d, incoming());
  resolveImportReview(d, "new");
  assert.equal(
    appendImportedTrack(d, incoming()).importReview.status,
    "separate",
  );
  assert.equal(d.tracks.length, 2);
});
test("next cover sync honors manually merged source ID and adds no duplicates", () => {
  const full = {
    tracks: [
      {
        id: "new",
        title: "ALIVE",
        aliases: [],
        songType: "cover",
        source: { source: "bestdori" },
      },
    ],
    versions: [
      { id: "new-v", trackId: "new", songType: "cover", performerIds: [] },
    ],
    performers: [],
    reviews: [],
  };
  const initial = data();
  appendImportedTrack(initial, incoming());
  initial.versions.push({
    id: "new-v",
    trackId: "new",
    displayName: "",
    note: "",
    tagIds: [],
  });
  resolveImportReview(initial, "new", "old");
  const a = { library: initial };
  const b = appendBandoriCovers(a.library, full);
  assert.equal(b.report.addedTracks, 0);
  assert.equal(b.report.addedVersions, 0);
  assert.equal(b.library.versions.find((v) => v.id === "new-v").trackId, "old");
});
