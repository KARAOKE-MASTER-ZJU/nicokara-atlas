import test from "node:test";
import assert from "node:assert/strict";
import {
  appendBandoriCovers,
  isBandoriCover,
  applyBandoriCoverLabels,
} from "../../dist/modules/metadata/sources/bandori/covers/library.js";
const source = { source: "moenotes", id: "moenotes:1" };
function catalog() {
  return {
    tracks: [
      {
        id: "new",
        title: "ALIVE",
        aliases: [],
        songType: null,
        sourceType: "アニメ",
        sources: [source],
      },
    ],
    versions: [
      {
        id: "new-v",
        trackId: "new",
        songType: null,
        performerIds: [],
        vocalistIds: [],
      },
    ],
    performers: [],
    reviews: [],
  };
}
function library() {
  return {
    tags: [
      {
        id: "performer-old",
        name: "日高愛",
        category: "performer",
        scope: "songVersion",
      },
    ],
    tracks: [
      { id: "old", title: "ALIVE", aliases: [], note: "manual", tagIds: [] },
    ],
    versions: [
      {
        id: "old-v",
        trackId: "old",
        displayName: "日高愛",
        tagIds: ["performer-old"],
        note: "",
      },
    ],
    videos: [],
  };
}

test("cover labels remove the BanG Dream project even when old IDs are reused, preserving other categories and originals", () => {
  const data = library();
  data.tags.push(
    { id: "project-old", name: "BanG Dream!", scope: "track" },
    { id: "cover-old", name: "邦多利翻唱", scope: "track" },
  );
  data.tracks[0].tagIds = ["project-old", "cover-old", "other"];
  data.tracks.push({ id: "original", tagIds: ["project-old"] });
  const versions = structuredClone(data.versions);
  assert.equal(applyBandoriCoverLabels(data), 1);
  assert.deepEqual(data.tracks[0].tagIds, ["cover-old", "other"]);
  assert.deepEqual(data.tracks[1].tagIds, ["project-old"]);
  assert.deepEqual(data.versions, versions);
  assert.equal(applyBandoriCoverLabels(data), 0);
});
test("Our Notes inclusion excludes originals, conflicts and unrelated unknown types", () => {
  const t = catalog().tracks[0];
  assert.equal(isBandoriCover(t), true);
  for (const change of [
    { songType: "original" },
    { typeConflict: true },
    { sourceType: "unknown" },
    { sources: [{ source: "bestdori" }] },
  ])
    assert.equal(isBandoriCover({ ...t, ...change }), false);
});

test("Bestdori tie-up is cover scope without treating other unknown tags as covers", () => {
  const track = {
    ...catalog().tracks[0],
    sourceType: "tie_up",
    sources: [{ source: "bestdori", id: "bestdori:music:351" }],
  };
  assert.equal(isBandoriCover(track), true);
  for (const change of [
    { songType: "original" },
    { typeConflict: true },
    { sourceType: "unknown" },
    { sources: [{ source: "other" }] },
  ])
    assert.equal(isBandoriCover({ ...track, ...change }), false);
  const input = library();
  input.tracks = [];
  input.versions = [];
  const full = catalog();
  full.tracks = [track];
  const result = appendBandoriCovers(input, full);
  assert.equal(result.report.addedTracks, 1);
  assert.equal(result.report.addedVersions, 1);
  assert(
    !result.library.tracks[0].tagIds.includes("metadata-project:bang-dream"),
  );
  assert(result.library.tracks[0].tagIds.includes("bandori-cover"));
  assert.equal(track.songType, null);
  assert.deepEqual(
    appendBandoriCovers(result.library, full).library,
    result.library,
  );
});

test("reviewed tie-up links the existing work but leaves imported singer unadded without replacing original", () => {
  const old = library();
  old.tracks[0].id = "LOCAL-1791524761131-3808";
  old.tracks[0].title = "スカイクラッドの観測者";
  old.versions[0].trackId = old.tracks[0].id;
  old.versions[0].displayName = "いとうかなこ";
  const full = catalog();
  full.tracks[0] = {
    ...full.tracks[0],
    title: old.tracks[0].title,
    sourceType: "tie_up",
    sources: [{ id: "bestdori:music:450", source: "bestdori" }],
  };
  full.performers = [{ id: "joint", name: "Roselia×いとうかなこ" }];
  full.versions[0].performerIds = ["joint"];
  const a = appendBandoriCovers(old, full);
  assert.equal(a.report.addedTracks, 0);
  assert.equal(a.report.linkedKnownWorks, 1);
  assert.equal(a.report.addedVersions, 1);
  assert.deepEqual(a.library.versions[0], old.versions[0]);
  assert.equal(a.library.versions[1].displayName, "");
  assert.deepEqual(a.library.versions[1].tagIds, ["performer-unadded"]);
  assert(!a.library.tags.some((t) => t.name === "Roselia"));
  assert.equal(a.library.versions[1].trackId, old.tracks[0].id);
  assert.deepEqual(a.library.tracks[0].additionalIds, ["new"]);
  assert.deepEqual(appendBandoriCovers(a.library, full).library, a.library);
  const edited = structuredClone(a.library);
  edited.versions[1].displayName = "人工歌手";
  edited.versions[1].tagIds = ["performer-old"];
  assert.deepEqual(appendBandoriCovers(edited, full).library, edited);
  full.performers[0].name = "different performer";
  const unverified = appendBandoriCovers(old, full);
  assert.equal(unverified.report.addedVersions, 0);
  assert.equal(unverified.reviews.length, 1);
});
test("exact title collisions defer without changing existing songs", () => {
  const old = library(),
    a = appendBandoriCovers(old, catalog());
  assert.equal(a.report.addedTracks, 0);
  assert.equal(a.report.addedVersions, 0);
  assert.equal(a.report.skippedTitleMatches, 1);
  assert.deepEqual(a.library, old);
  assert.deepEqual(a.reviews[0].evidence.candidateIds, ["old"]);
});
test("case and punctuation remain distinct and repeated imports are idempotent", () => {
  for (const title of ["Alive", "ALIVE!", "ＡＬＩＶＥ", "ALIVE "]) {
    const full = catalog();
    full.tracks[0].title = title;
    const a = appendBandoriCovers(library(), full);
    assert.equal(a.report.addedTracks, 1);
    assert.equal(a.report.addedVersions, 1);
    assert.equal(
      JSON.stringify(appendBandoriCovers(a.library, full).library),
      JSON.stringify(a.library),
    );
  }
});
test("different cover groups with exact same titles defer instead of duplicating", () => {
  const full = catalog();
  full.tracks.push({ ...full.tracks[0], id: "other" });
  full.versions.push({ ...full.versions[0], id: "other-v", trackId: "other" });
  const old = library();
  old.tracks = [];
  old.versions = [];
  const a = appendBandoriCovers(old, full);
  assert.equal(a.library.tracks.length, 1);
  assert.equal(a.library.versions.length, 1);
  assert.equal(a.reviews.length, 1);
});
test("human linked source preserves manual version", () => {
  const old = library();
  old.tracks[0].additionalIds = ["new"];
  const a = appendBandoriCovers(old, catalog());
  assert.equal(a.report.addedVersions, 0);
  assert.deepEqual(a.library.versions, old.versions);
});
test("migrates pending singer into performer group and preserves later manual credits", () => {
  const old = library();
  old.tags.push({
    id: "bandori-cover-singer-pending",
    name: "未导入歌手",
    category: "导入状态",
    scope: "songVersion",
  });
  old.tracks.push({
    id: "new",
    title: "ALIVE",
    aliases: [],
    note: "",
    tagIds: [],
  });
  old.versions.push({
    id: "new-v",
    trackId: "new",
    displayName: "",
    note: "",
    tagIds: ["bandori-cover-singer-pending"],
  });
  const a = appendBandoriCovers(old, catalog()).library;
  assert.equal(a.tags.find((t) => t.id === "performer-unadded").name, "未添加");
  assert.equal(
    a.tags.find((t) => t.id === "performer-unadded").category,
    "performer",
  );
  assert.deepEqual(a.versions[1].tagIds, ["performer-unadded"]);
  a.versions[1].tagIds = ["performer-old"];
  a.versions[1].displayName = "manual";
  const b = appendBandoriCovers(a, catalog()).library;
  assert.deepEqual(b.versions[1], a.versions[1]);
});
