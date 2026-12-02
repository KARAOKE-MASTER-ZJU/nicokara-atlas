import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyBandoriOriginalCredits,
  applyAutomaticBandoriOriginalCredits,
} from "../../dist/modules/metadata/sources/bandori/covers/original-credits.js";
import { appendBandoriCovers } from "../../dist/modules/metadata/sources/bandori/covers/library.js";
const entry = {
  trackId: "t",
  versionId: "v",
  title: "Song",
  artistNames: ["Singer"],
  sourceTitle: "Song",
  sourceCredit: "Singer",
  sourceUrl: "https://zh.moegirl.org.cn/BanG_Dream!#Song",
};
const manifest = { entries: [entry] };
const full = {
  tracks: [
    {
      id: "t",
      title: "Song",
      aliases: [],
      sources: [{ id: "bestdori:music:8" }],
    },
  ],
};
const source = {
  records: [
    {
      sourceSongId: "8",
      sourceTitle: "Song",
      sourceCredit: "Singer",
      sourceUrl: entry.sourceUrl,
    },
  ],
  failures: [],
  collectedAt: "2026-10-13",
};
function library() {
  return {
    tags: [
      { id: "bandori-cover", name: "邦多利翻唱", scope: "track" },
      {
        id: "performer-unadded",
        name: "未添加",
        scope: "songVersion",
        category: "performer",
      },
      { id: "custom", name: "Custom", scope: "songVersion" },
    ],
    tracks: [
      { id: "t", title: "Song", tagIds: ["bandori-cover"], note: "manual" },
    ],
    versions: [
      {
        id: "v",
        trackId: "t",
        displayName: "",
        tagIds: ["performer-unadded", "custom"],
        note: "keep",
      },
    ],
    videos: [
      { id: "resource", songVersionId: "v", url: "https://example.com/video" },
    ],
  };
}

test("fills missing originals, keeps IDs, source evidence, custom tags, songs and resources, and is idempotent", () => {
  const data = library(),
    before = structuredClone(data);
  const report = applyBandoriOriginalCredits(
    data,
    manifest,
    "2026-10-13T00:00:00Z",
  );
  assert.equal(report.updated.length, 1);
  assert.equal(report.createdTags, 1);
  assert.equal(data.versions[0].displayName, "Singer");
  assert.equal(data.versions[0].id, "v");
  assert.equal(data.versions[0].note, "keep");
  assert(!data.versions[0].tagIds.includes("performer-unadded"));
  assert(data.versions[0].tagIds.includes("custom"));
  assert.deepEqual(data.tracks, before.tracks);
  assert.deepEqual(data.videos, before.videos);
  assert.equal(
    data.versions[0].originalArtistSource.evidence[0].sourceCredit,
    "Singer",
  );
  const applied = structuredClone(data);
  assert.equal(applyBandoriOriginalCredits(data, manifest).updated.length, 0);
  assert.deepEqual(data, applied);
});
test("existing manual display, singer tags, and original evidence are never overwritten", () => {
  for (const setup of [
    (d) => (d.versions[0].displayName = "Manual"),
    (d) => {
      d.tags.push({
        id: "performer-known",
        name: "Known",
        scope: "songVersion",
        category: "performer",
      });
      d.versions[0].tagIds.push("performer-known");
    },
    (d) => (d.versions[0].originalArtistSource = { provider: "netease" }),
  ]) {
    const data = library();
    setup(data);
    const before = structuredClone(data);
    assert.equal(applyBandoriOriginalCredits(data, manifest).updated.length, 0);
    assert.deepEqual(data, before);
  }
});
test("reuses a unique existing performer alias and never reuses an uploader with that name", () => {
  const data = library();
  data.tags.push(
    { id: "uploader-1", name: "Singer", scope: "video", category: "uploader" },
    {
      id: "performer-existing",
      name: "Canonical",
      scope: "songVersion",
      category: "歌手/乐队",
      aliases: ["Singer"],
    },
  );
  const report = applyBandoriOriginalCredits(data, manifest);
  assert.equal(report.createdTags, 0);
  assert.equal(data.versions[0].displayName, "Canonical");
  assert(data.versions[0].tagIds.includes("performer-existing"));
  assert(!data.versions[0].tagIds.includes("uploader-1"));
});
test("changed identity, missing cover label and ambiguous singer tags defer without mutation", () => {
  for (const setup of [
    (d) => (d.tracks[0].title = "Another"),
    (d) => (d.versions[0].id = "another"),
    (d) => (d.tracks[0].tagIds = []),
    (d) => {
      for (const id of ["a", "b"])
        d.tags.push({
          id: "performer-" + id,
          name: "Singer",
          scope: "songVersion",
          category: "performer",
        });
    },
  ]) {
    const data = library();
    setup(data);
    const before = structuredClone(data);
    assert.equal(applyBandoriOriginalCredits(data, manifest).updated.length, 0);
    assert.deepEqual(data, before);
  }
});
test("reviewed manifest contains 19 unique identities with explicit original credits and section URLs", () => {
  const data = JSON.parse(
    readFileSync(
      new URL(
        "../../resources/bandori-moegirl-original-credits.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(data.entries.length, 19);
  assert.equal(new Set(data.entries.map((e) => e.versionId)).size, 19);
  for (const row of data.entries) {
    assert(
      row.trackId &&
        row.title &&
        row.sourceTitle &&
        row.sourceCredit &&
        row.artistNames.length,
    );
    assert(row.sourceUrl.includes("%E9%A2%9D%E5%A4%96%E6%AD%8C%E6%9B%B2#"));
  }
});

test("automatic sync uses source identity and title, preserves prior credits, and leaves no-match placeholders", () => {
  const data = library();
  assert.equal(
    applyAutomaticBandoriOriginalCredits(data, full, source).updated.length,
    1,
  );
  const applied = structuredClone(data);
  assert.equal(
    applyAutomaticBandoriOriginalCredits(data, full, source).updated.length,
    0,
  );
  assert.deepEqual(data, applied);
  for (const records of [
    [],
    [{ ...source.records[0], sourceSongId: "9" }],
    [{ ...source.records[0], sourceTitle: "Other" }],
    [...source.records, { ...source.records[0], sourceCredit: "Another" }],
    [{ ...source.records[0], sourceCredit: "かぴ/早见沙织" }],
    [{ ...source.records[0], sourceCredit: "未知" }],
    [{ ...source.records[0], sourceCredit: "Singer、未知" }],
  ]) {
    const pending = library(),
      before = structuredClone(pending);
    const report = applyAutomaticBandoriOriginalCredits(pending, full, {
      ...source,
      records,
    });
    assert.equal(report.updated.length, 0);
    assert.deepEqual(pending, before);
    assert.equal(report.unmatched.length, 1);
  }
});

test("freshly imported cover versions are filled during the same synchronization without adding another version", () => {
  const data = library();
  data.tracks = [];
  data.versions = [];
  data.videos = [];
  const catalog = {
    tracks: [
      {
        ...full.tracks[0],
        songType: "cover",
        songTypeConflict: false,
        sourceType: "anime",
      },
    ],
    versions: [{ id: "fresh-v", trackId: "t", performerIds: [] }],
    performers: [],
    reviews: [],
  };
  const imported = appendBandoriCovers(data, catalog).library;
  assert.deepEqual(imported.versions[0].tagIds, ["performer-unadded"]);
  assert.equal(
    applyAutomaticBandoriOriginalCredits(imported, catalog, source).updated
      .length,
    1,
  );
  assert.equal(imported.versions.length, 1);
  assert.equal(imported.versions[0].id, "fresh-v");
  assert.equal(imported.versions[0].displayName, "Singer");
});
test("extra-song title evidence supports whitespace and typography but keeps punctuation distinctions", () => {
  const data = library();
  data.tracks[0].title = "ぼなぺてぃーと♡Ｓ";
  const catalog = {
    tracks: [{ ...full.tracks[0], title: data.tracks[0].title }],
  };
  const credits = {
    ...source,
    records: [
      {
        sourceTitle: "ぼなぺてぃーと ♡Ｓ",
        sourceCredit: "ブレンド・Ａ（和氣あず未、鬼頭明里、春野杏）",
        sourceUrl: entry.sourceUrl,
      },
    ],
  };
  assert.equal(
    applyAutomaticBandoriOriginalCredits(data, catalog, credits).updated.length,
    1,
  );
  assert.equal(data.versions[0].displayName, "ブレンド・A");
  const pending = library();
  assert.equal(
    applyAutomaticBandoriOriginalCredits(pending, full, {
      ...source,
      records: [{ ...source.records[0], sourceTitle: "Song!" }],
    }).updated.length,
    0,
  );
});
